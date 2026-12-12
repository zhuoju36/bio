/**
 * 「指标看板」的 **M2 扩展**（快照 / 对比 / 导出）DOM 语义测试（ADR-0067 M2 §3/§4）。
 *
 * 与 `metrics-dashboard.test.js`（M1 汇总/分业态/约束）分开：这里只钉 M2 新增的
 * 四个稳定钩子与它们的交互：
 *
 *  - `metrics-save-snapshot`：有结果时保存成功、无结果/存储失败时**在面板上给原因**；
 *  - `metrics-snapshot-list` / `metrics-snapshot-item`：一行一个快照（标签/时间/FAR/密度/高度），
 *    点击选中 → `metrics-comparison` 显示当前 vs 快照的差值表，再点取消 → 隐藏；
 *  - `metrics-snapshot-remove`：删除后清单与对比一起收起；
 *  - `metrics-export-format`（markdown/csv/html）+ `metrics-export`：导出的就是屏幕那份
 *    result（不重算），文件名/正文由注入的下载函数捕获；无结果时给可读提示。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/index.js'
import { METRICS_ROLES, createMetricsDashboardPanel } from '../metrics-dashboard.js'
import { createSnapshotStore } from '../metrics-snapshots.js'
import { createStubDocument, click, findByData } from './dom-stub.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('指标看板没有声明区域')
  },
  setData() {},
}

/** 内存 storage（与 localStorage 同形）。 */
function memoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  }
}

/** 10 m × 10 m × 6 m 的盒子 + 200 m² 净用地：FAR 1.00、密度 50.0%。 */
function sampleResult({ netArea = 200e6, constraints = { maxFar: 2, maxDensity: 0.6, maxHeight: 10000 } } = {}) {
  const result = computeMetrics({
    buildings: [
      {
        id: 'body-1',
        height: 6000,
        footprint: [
          [0, 0],
          [10000, 0],
          [10000, 10000],
          [0, 10000],
        ],
      },
    ],
    site: { netArea, constraints },
  })
  assert.equal(result.ok, true)
  return result
}

function readyState(result) {
  return {
    status: 'ready',
    result,
    reason: null,
    warnings: result?.warnings ?? [],
    inputWarnings: [],
    site: { bound: true, netArea: 200e6, source: 'site', hasServices: true, serviceId: 'site.context.v1', cityName: '上海市' },
    meshCount: 1,
    skippedCount: 0,
    buildingCount: 1,
    methods: result?.methods ?? null,
    footprintMethod: 'aabb-bbox',
    computeCount: 1,
    lastComputedAt: 0,
    revision: 1,
  }
}

/** 假 live：状态可改；`emit()` 触发面板的订阅回调（等价于一次节流重算完成）。 */
function fakeLive(initial) {
  let state = initial
  const listeners = new Set()
  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    activate: () => state,
    deactivate() {},
    setState(next) {
      state = next
      for (const listener of [...listeners]) listener(state)
    },
  }
}

/** 挂载面板：注入内存快照存储 + 假下载（捕获"导出了什么"）。 */
function mountPanel({ live, snapshots, now = () => 1_700_000_000_000 } = {}) {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const downloads = []
  const store =
    snapshots ??
    createSnapshotStore({ storage: memoryStorage(), now })
  const panel = createMetricsDashboardPanel({
    live,
    snapshots: store,
    download: (report) => {
      downloads.push(report)
      return { ok: true, fileName: report.fileName }
    },
  })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  const element = (role) => findByData(container, 'role', role)[0]
  return {
    container,
    panel,
    store,
    downloads,
    unmount,
    element,
    all(role) {
      return findByData(container, 'role', role)
    },
    text(role) {
      const node = element(role)
      return node === undefined ? '' : node.textContent
    },
  }
}

test('版面：M2 的四个稳定钩子都在，格式下拉默认 Markdown 且三选一', () => {
  const live = fakeLive(readyState(sampleResult()))
  const ui = mountPanel({ live })
  try {
    assert.ok(ui.element(METRICS_ROLES.saveSnapshot) !== undefined)
    assert.equal(ui.element(METRICS_ROLES.saveSnapshot).textContent, '保存快照')
    assert.ok(ui.element(METRICS_ROLES.snapshotList) !== undefined)
    assert.ok(ui.element(METRICS_ROLES.exportButton) !== undefined)
    assert.equal(ui.element(METRICS_ROLES.exportButton).textContent, '导出指标表')

    const select = ui.element(METRICS_ROLES.exportFormat)
    assert.ok(select !== undefined)
    assert.equal(select.value, 'markdown')
    assert.deepEqual(
      select.children.map((option) => option.value),
      ['markdown', 'csv', 'html'],
    )
    assert.deepEqual(
      select.children.map((option) => option.textContent),
      ['Markdown', 'CSV', 'HTML'],
    )

    // 没有快照时清单给一条空提示（不是空白块）。
    assert.match(ui.text(METRICS_ROLES.snapshotList), /还没有快照/)
    // 对比表初始隐藏。
    assert.equal(ui.element(METRICS_ROLES.comparison).hidden, true)
  } finally {
    ui.unmount()
  }
})

test('保存快照：按钮 + 标签输入 → 清单新增一行，说明里带 FAR/密度/高度', () => {
  const live = fakeLive(readyState(sampleResult()))
  const ui = mountPanel({ live })
  try {
    const labelInput = ui.element(METRICS_ROLES.snapshotLabelInput)
    assert.ok(labelInput !== undefined)
    labelInput.value = '方案 A'

    click(ui.element(METRICS_ROLES.saveSnapshot))

    const items = ui.all(METRICS_ROLES.snapshotItem)
    assert.equal(items.length, 1, '清单里出现一条快照')
    assert.match(items[0].textContent, /方案 A/)
    assert.match(items[0].textContent, /FAR 1\.00/)
    assert.match(items[0].textContent, /密度 50\.0%/)
    assert.match(items[0].textContent, /高 6\.0 m/)
    assert.match(items[0].textContent, /2023-11-14 22:13/, '时间按 ISO 截到分钟')
    assert.equal(items[0].dataset.snapshotId, ui.store.list()[0].id)

    assert.match(ui.text(METRICS_ROLES.snapshotNote), /已保存「方案 A」/)
    assert.equal(ui.store.list().length, 1)
    assert.equal(labelInput.value, '', '保存成功后清空标签输入')
  } finally {
    ui.unmount()
  }
})

test('保存失败不静默：存储抛错 → 面板写原因，清单保持为空', () => {
  const live = fakeLive(readyState(sampleResult()))
  const store = createSnapshotStore({
    storage: {
      getItem: () => null,
      setItem() {
        throw new Error('QuotaExceededError')
      },
    },
  })
  const ui = mountPanel({ live, snapshots: store })
  try {
    click(ui.element(METRICS_ROLES.saveSnapshot))
    assert.match(ui.text(METRICS_ROLES.snapshotNote), /保存快照失败/)
    assert.match(ui.text(METRICS_ROLES.snapshotNote), /额度|QuotaExceededError/)
    assert.equal(ui.all(METRICS_ROLES.snapshotItem).length, 0)
  } finally {
    ui.unmount()
  }
})

test('没有结果时保存/导出都是可读提示，不生成空快照/空文件', () => {
  const live = fakeLive({ status: 'no-viewport', result: null, reason: '视口未就绪（没有 sceneMesh）' })
  const ui = mountPanel({ live })
  try {
    click(ui.element(METRICS_ROLES.saveSnapshot))
    assert.match(ui.text(METRICS_ROLES.snapshotNote), /没有可保存的指标结果/)
    assert.equal(ui.store.list().length, 0)

    click(ui.element(METRICS_ROLES.exportButton))
    assert.match(ui.text(METRICS_ROLES.exportStatus), /没有可导出的指标结果/)
    assert.match(ui.text(METRICS_ROLES.exportStatus), /视口未就绪/)
    assert.equal(ui.downloads.length, 0, '没有结果不触发下载')
  } finally {
    ui.unmount()
  }
})

test('快照对比：点击条目显示差值表，再点隐藏；删除后收起', () => {
  const live = fakeLive(readyState(sampleResult()))
  const ui = mountPanel({ live })
  try {
    click(ui.element(METRICS_ROLES.saveSnapshot))
    const item = ui.all(METRICS_ROLES.snapshotItem)[0]
    const comparison = () => ui.element(METRICS_ROLES.comparison)
    assert.equal(comparison().hidden, true)

    click(item)
    assert.equal(comparison().hidden, false)
    const text = comparison().textContent
    assert.match(text, /对比：当前 vs 方案 1/)
    for (const label of ['容积率 FAR', '建筑密度', '总建筑面积', '计容建筑面积', '最高建筑高度', '达标状态']) {
      assert.match(text, new RegExp(label))
    }
    // 当前与快照是同一份结果：差值 0 与状态行 —（状态没有数值差）。
    assert.match(text, /\+?0\.00/)
    assert.match(text, /—/)
    // 选中态有稳定类名。
    assert.match(ui.all(METRICS_ROLES.snapshotItem)[0].className, /is-selected/)

    // 再点一次：取消选中，对比表隐藏。
    click(ui.all(METRICS_ROLES.snapshotItem)[0])
    assert.equal(comparison().hidden, true)

    // 选中后删除快照：清单清空、对比收起。
    click(ui.all(METRICS_ROLES.snapshotItem)[0])
    assert.equal(comparison().hidden, false)
    click(ui.element(METRICS_ROLES.snapshotRemove))
    assert.equal(ui.store.list().length, 0)
    assert.equal(ui.all(METRICS_ROLES.snapshotItem).length, 0)
    assert.equal(comparison().hidden, true)
    assert.match(ui.text(METRICS_ROLES.snapshotNote), /已删除快照/)
  } finally {
    ui.unmount()
  }
})

test('导出：选 CSV/HTML 时导出的正文与文件名跟着变，且内容来自同一份 result', () => {
  const result = sampleResult()
  const live = fakeLive(readyState(result))
  const ui = mountPanel({ live })
  try {
    const select = ui.element(METRICS_ROLES.exportFormat)

    // 默认 Markdown
    click(ui.element(METRICS_ROLES.exportButton))
    assert.equal(ui.downloads.length, 1)
    assert.equal(ui.downloads[0].format, 'markdown')
    assert.match(ui.downloads[0].fileName, /^经济技术指标-上海市-\d{8}\.md$/)
    assert.match(ui.downloads[0].text, /^# 经济技术指标表/)
    assert.match(ui.downloads[0].text, /总建筑面积 \| 200\.0 m²/)
    assert.match(ui.text(METRICS_ROLES.exportStatus), /已导出/)

    // CSV
    select.value = 'csv'
    click(ui.element(METRICS_ROLES.exportButton))
    assert.equal(ui.downloads.length, 2)
    assert.equal(ui.downloads[1].format, 'csv')
    assert.match(ui.downloads[1].fileName, /\.csv$/)
    assert.match(ui.downloads[1].text, /^metric,value,unit,limit,status/)
    assert.match(ui.downloads[1].text, /^容积率,1\.00,,2\.00,ok$/m)

    // HTML：自包含 + 免责声明
    select.value = 'html'
    click(ui.element(METRICS_ROLES.exportButton))
    assert.equal(ui.downloads.length, 3)
    assert.equal(ui.downloads[2].format, 'html')
    assert.match(ui.downloads[2].fileName, /\.html$/)
    assert.match(ui.downloads[2].text, /^<!doctype html>/)
    assert.match(ui.downloads[2].text, /计算摘要，不替代报建\/审查/)
    assert.doesNotMatch(ui.downloads[2].text, /https?:\/\//i)

    // 导出正文与屏幕上的数字同源：FAR 1.00 / 密度 50.0%。
    assert.equal(ui.text(METRICS_ROLES.far), '1.00')
    assert.match(ui.downloads[0].text, /容积率 FAR \| 1\.00/)
  } finally {
    ui.unmount()
  }
})

test('导出：选中快照时把对比表写进报表；下载失败在面板给原因', () => {
  const result = sampleResult()
  const live = fakeLive(readyState(result))
  const ui = mountPanel({ live })
  try {
    click(ui.element(METRICS_ROLES.saveSnapshot))
    click(ui.all(METRICS_ROLES.snapshotItem)[0])
    click(ui.element(METRICS_ROLES.exportButton))
    assert.equal(ui.downloads.length, 1)
    assert.match(ui.downloads[0].text, /## 对比（当前 vs 快照）/)
    assert.match(ui.downloads[0].text, /方案 1/)
  } finally {
    ui.unmount()
  }

  // 下载函数失败（例如宿主的 Blob 不可用）：面板把原因写出来，不静默。
  const failingLive = fakeLive(readyState(sampleResult()))
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const panel = createMetricsDashboardPanel({
    live: failingLive,
    snapshots: createSnapshotStore({ storage: memoryStorage(), now: () => 1 }),
    download: () => ({ ok: false, reason: '当前宿主没有 Blob 构造函数' }),
  })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  try {
    const exportButton = findByData(container, 'role', METRICS_ROLES.exportButton)[0]
    click(exportButton)
    const status = findByData(container, 'role', METRICS_ROLES.exportStatus)[0]
    assert.match(status.textContent, /导出失败/)
    assert.match(status.textContent, /Blob/)
  } finally {
    unmount()
  }
})

test('快照上限 10：面板保存第 11 个时说明挤掉了哪个 id', () => {
  const live = fakeLive(readyState(sampleResult()))
  let clock = 1_700_000_000_000
  const store = createSnapshotStore({ storage: memoryStorage(), now: () => clock })
  const ui = mountPanel({ live, snapshots: store, now: () => clock })
  try {
    for (let index = 1; index <= 10; index += 1) {
      clock += 1000
      click(ui.element(METRICS_ROLES.saveSnapshot))
    }
    assert.equal(ui.all(METRICS_ROLES.snapshotItem).length, 10)
    const oldestId = ui.store.list().at(-1).id

    clock += 1000
    click(ui.element(METRICS_ROLES.saveSnapshot))
    assert.equal(ui.all(METRICS_ROLES.snapshotItem).length, 10, '超出上限后仍只显示 10 条')
    assert.match(ui.text(METRICS_ROLES.snapshotNote), /丢最旧快照/)
    assert.match(ui.text(METRICS_ROLES.snapshotNote), new RegExp(oldestId))
  } finally {
    ui.unmount()
  }
})
