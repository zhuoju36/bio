/**
 * 「累计日照」面板（`client/analysis-panel.js`）的 DOM 语义测试（M2）。
 *
 * 用最小 DOM 替身跑生产面板代码，钉住用户真正会走的路：
 *
 *  - 执行 → 进度 → 结果摘要（N 点 / M 时刻 / 步长 K / 模式 worker|inline）→
 *    colorbar 出现 → 云图 provider 收到结果；
 *  - 取消 → 状态「已取消」、不再写结果；
 *  - `api.viewport` 缺失 → 可读原因 + 执行禁用（点下去也不假装开始）；
 *  - 没有模型 / 时间窗不整除 → 可读错误，不抛到用户面前；
 *  - 计算日切换 → 默认时间窗按规范日切换；用户改过窗口后不被覆盖；
 *  - 模型/参数变化 → 结果标记为"可能已过期"。
 *
 * 面板只写 `state` 与 `agent`（runner/heatmap），不直接碰 three 场景；
 * 这里给的是真实 `createSunlightHeatmapProvider()` + 真 three Scene（不需要
 * WebGL），所以"面板 → 云图"这条链路是端到端验证的。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import {
  SUNLIGHT_ANALYSIS_PANEL_ID,
  createSunlightAnalysisPanel,
  parseClockText,
} from '../analysis-panel.js'
import { createSunlightHeatmapProvider } from '../analysis/heatmap-provider.js'
import { createSunlightRunner } from '../analysis/runner.js'
import { SUNLIGHT_STYLES } from '../styles.js'
import { createViewerState } from '../viewer-state.js'
import { createStubDocument, findByClass, findByData } from './dom-stub.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('累计日照面板没有声明区域')
  },
  setData() {},
}

function createFakeOwnership() {
  const owned = new Set()
  return {
    get size() {
      return owned.size
    },
    add(resource) {
      owned.add(resource)
      return resource
    },
    release(resource) {
      if (!owned.has(resource)) return false
      owned.delete(resource)
      resource?.dispose?.()
      return true
    },
    has(resource) {
      return owned.has(resource)
    },
    dispose() {
      for (const resource of owned) resource?.dispose?.()
      owned.clear()
    },
  }
}

/** 一个 20 m × 20 m 的水平板（4 个唯一顶点）。 */
function floorSnapshot() {
  return {
    revision: 1,
    lengthUnit: 'm',
    meshes: [
      {
        bodyId: 'floor-1',
        positions: new Float32Array([
          -10, -10, 0,
          10, -10, 0,
          10, 10, 0,
          -10, 10, 0,
        ]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
  }
}

function createFakeViewport(snapshot = floorSnapshot()) {
  const listeners = new Set()
  return {
    attached: true,
    sceneMesh: () => snapshot,
    setSnapshot(next) {
      snapshot = next
      for (const listener of [...listeners]) listener({ revision: 2, kinds: ['geometry'] })
    },
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    get listenerCount() {
      return listeners.size
    },
  }
}

function mountPanel(options = {}) {
  const document = createStubDocument()
  const container = document.createElement('div')
  const state = options.state ?? createViewerState()
  const viewport = options.viewport === undefined ? createFakeViewport() : options.viewport
  const scene = new THREE.Scene()
  const ownership = createFakeOwnership()
  const heatmap = createSunlightHeatmapProvider()
  heatmap.build({
    scene,
    units: { length: 'm' },
    ownership,
    requestRender: () => {},
  })
  const runner =
    options.runner ??
    createSunlightRunner({
      workerFactory: () => null,
      yieldToEventLoop: () => Promise.resolve(),
    })
  const styleCalls = []
  const downloads = []
  const panel = createSunlightAnalysisPanel({
    state,
    viewport,
    heatmap,
    runner,
    session: options.session ?? null,
    siteLink: options.siteLink ?? null,
    // 报告导出注入假下载：测试不依赖真实 Blob/URL.createObjectURL。
    download: options.download ?? ((file) => downloads.push(file)),
    injectStylesOnce: (id, css) => {
      styleCalls.push({ id, css })
      return () => {}
    },
    styles: SUNLIGHT_STYLES,
  })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  const byRole = (role) => findByData(container, 'role', role)[0]
  return {
    document,
    container,
    panel,
    unmount,
    state,
    viewport,
    heatmap,
    scene,
    ownership,
    runner,
    styleCalls,
    downloads,
    byRole,
    root: () => byRole('sunlight-analysis-panel'),
  }
}

async function waitFor(predicate, label = '条件') {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  throw new Error(`等待${label}超时。`)
}

test('面板身份与初始状态：id 带命名空间、执行可用、取消禁用、摘要占位', () => {
  const fixture = mountPanel()
  try {
    assert.equal(SUNLIGHT_ANALYSIS_PANEL_ID, 'bio-plugin-sunlight.analysis')
    assert.equal(fixture.panel.id, SUNLIGHT_ANALYSIS_PANEL_ID)
    assert.equal(fixture.panel.slot, 'right')
    assert.equal(fixture.styleCalls[0].id, SUNLIGHT_ANALYSIS_PANEL_ID)
    assert.equal(fixture.byRole('sunlight-analysis-run').disabled, false)
    assert.equal(fixture.byRole('sunlight-analysis-cancel').disabled, true)
    assert.equal(fixture.byRole('sunlight-analysis-samples').textContent, '—')
    assert.equal(
      fixture.byRole('sunlight-analysis-compliance').textContent,
      '—',
      '没有结果时达标率必须是占位，不能编造数值',
    )
    // 规范日默认窗口：默认状态是冬至 → 9:00–15:00。
    assert.equal(fixture.byRole('sunlight-analysis-start').value, '09:00')
    assert.equal(fixture.byRole('sunlight-analysis-end').value, '15:00')
    assert.equal(fixture.byRole('sunlight-analysis-step').value, '10')
    assert.equal(fixture.byRole('sunlight-analysis-progress').value, 0)
    assert.equal(fixture.byRole('sunlight-analysis-max-samples').value, '20000')
    // M3：气候区划与老年人标准选项（读同一份 viewer-state）。
    assert.equal(fixture.byRole('sunlight-analysis-zone').value, 'II')
    assert.equal(fixture.byRole('sunlight-analysis-elderly').checked, false)
    // 没有结果时导出禁用。
    assert.equal(fixture.byRole('sunlight-analysis-export').disabled, true)
  } finally {
    fixture.unmount()
  }
})

test('执行 → 进度 → 结果摘要 → colorbar → 云图收到结果', async () => {
  const fixture = mountPanel()
  try {
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () => fixture.byRole('sunlight-analysis-status').textContent === '已完成',
      '分析完成',
    )

    // 4 个顶点 × 36 个时刻（冬至 9:00–15:00、步长 10、北京）→ 360 分钟。
    assert.equal(fixture.byRole('sunlight-analysis-samples').textContent, '4')
    assert.equal(fixture.byRole('sunlight-analysis-instants').textContent, '36')
    assert.equal(fixture.byRole('sunlight-analysis-step').value, '10')
    assert.match(fixture.byRole('sunlight-analysis-mode').textContent, /inline/)
    assert.equal(fixture.byRole('sunlight-analysis-mean').textContent, '360 分钟')
    assert.equal(fixture.byRole('sunlight-analysis-min').textContent, '360 分钟')
    assert.equal(fixture.byRole('sunlight-analysis-max').textContent, '360 分钟')
    assert.equal(fixture.byRole('sunlight-analysis-window').textContent, '360 分钟')
    // 默认状态：北京（Ⅱ 区）、冬至日。GB 50180-2018 4.0.9 给 Ⅱ 区定的是
    // 大寒日 ≥2h，所以冬至日的结果**不能**套阈值 → 数据不足（不静默判达标）。
    assert.equal(
      fixture.byRole('sunlight-analysis-compliance').textContent,
      '数据不足（未判定）',
    )
    assert.match(
      fixture.byRole('sunlight-analysis-judgment-note').textContent,
      /未能判定/,
    )
    assert.equal(fixture.root().dataset.verdict, 'insufficient-data')
    const explain = fixture.byRole('sunlight-analysis-explain').textContent
    assert.match(explain, /当前结果基于 4 个采样点、36 个时刻、步长 10 分钟、模式 inline/)

    // 进度条走到 100%（原生 progress：value/max 语义）。
    const progressBar = fixture.byRole('sunlight-analysis-progress')
    assert.equal(progressBar.value, 4)
    assert.equal(progressBar.max, 4)
    assert.equal(progressBar.dataset.percent, '100')

    // colorbar 真的渲染出来，刻度是"窗口时长 → 0"（小时）。
    const colorbars = findByClass(fixture.container, 'bio-viewport-colorbar')
    assert.equal(colorbars.length, 1)
    const colorbar = colorbars[0]
    assert.equal(colorbar.dataset.tickCount, '5')
    const tickColumn = colorbar.childNodes[1].childNodes[0]
    assert.deepEqual(
      tickColumn.childNodes.map((node) => node.textContent),
      ['6.0', '4.5', '3.0', '1.5', '0.0'],
    )
    assert.equal(colorbar.childNodes[0].textContent, '累计日照（h）')

    // 云图 provider：M3 默认 mesh 模式（顶点着色副本网格），4 个顶点全部着色。
    const stats = fixture.heatmap.stats()
    assert.equal(stats.mode, 'mesh')
    assert.equal(stats.vertexCount, 4)
    assert.equal(stats.pointCount, 0)
    assert.equal(stats.windowMinutes, 360)
    assert.equal(stats.ratioMin, 1)
    assert.equal(stats.ratioMax, 1)
    assert.equal(fixture.scene.children.length, 1)

    // M3：有结果后导出可用。
    assert.equal(fixture.byRole('sunlight-analysis-export').disabled, false)

    assert.equal(fixture.byRole('sunlight-analysis-run').disabled, false)
    assert.equal(fixture.byRole('sunlight-analysis-cancel').disabled, true)
  } finally {
    fixture.unmount()
  }
})

test('取消：状态「已取消」，不再写结果/云图', async () => {
  const gates = []
  const runner = createSunlightRunner({
    workerFactory: () => null,
    inlineChunkSamples: 2,
    yieldToEventLoop: () => new Promise((resolve) => gates.push(resolve)),
  })
  const fixture = mountPanel({ runner })
  try {
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    // 第一次让出（面板 await 一拍后建树）；放行后等第一块算完。
    await waitFor(() => gates.length > 0, 'inline 启动')
    gates.shift()()
    await waitFor(
      () => gates.length > 0 && fixture.byRole('sunlight-analysis-status').textContent === '正在计算…',
      'inline 第一块结束',
    )
    fixture.byRole('sunlight-analysis-cancel').dispatch('click')
    assert.equal(fixture.byRole('sunlight-analysis-status').textContent, '已取消')
    while (gates.length > 0) gates.shift()()
    await new Promise((resolve) => setTimeout(resolve, 5))

    // 取消后不得再写结果。
    assert.equal(fixture.byRole('sunlight-analysis-samples').textContent, '—')
    assert.equal(fixture.byRole('sunlight-analysis-explain').hidden, true)
    assert.equal(fixture.heatmap.stats().pointCount, 0)
    assert.equal(fixture.byRole('sunlight-analysis-run').disabled, false)
    assert.equal(fixture.byRole('sunlight-analysis-cancel').disabled, true)
  } finally {
    fixture.unmount()
  }
})

test('api.viewport 缺失：可读原因常驻、执行禁用、点下去也不假装开始', () => {
  const fixture = mountPanel({ viewport: null })
  try {
    const warning = fixture.byRole('sunlight-analysis-warning')
    assert.equal(warning.hidden, false)
    assert.match(warning.textContent, /三维视口未就绪/)
    assert.match(warning.textContent, /api\.viewport/)
    assert.equal(fixture.byRole('sunlight-analysis-run').disabled, true)

    fixture.byRole('sunlight-analysis-run').dispatch('click')
    const error = fixture.byRole('sunlight-analysis-error')
    assert.equal(error.hidden, false)
    assert.match(error.textContent, /三维视口未就绪/)
    assert.equal(fixture.byRole('sunlight-analysis-status').textContent, '执行失败')
    assert.equal(fixture.byRole('sunlight-analysis-samples').textContent, '—')
  } finally {
    fixture.unmount()
  }
})

test('场景没有模型：可读错误「没有可分析的三角网格」', () => {
  const fixture = mountPanel({ viewport: createFakeViewport({ revision: 1, lengthUnit: 'm', meshes: [] }) })
  try {
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    const error = fixture.byRole('sunlight-analysis-error')
    assert.equal(error.hidden, false)
    assert.match(error.textContent, /没有可分析的三角网格/)
    assert.equal(fixture.byRole('sunlight-analysis-status').textContent, '执行失败')
  } finally {
    fixture.unmount()
  }
})

test('时间窗不整除步长：可读错误，不开始分析', () => {
  const fixture = mountPanel()
  try {
    const start = fixture.byRole('sunlight-analysis-start')
    start.value = '08:13'
    start.dispatch('change')
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    const error = fixture.byRole('sunlight-analysis-error')
    assert.equal(error.hidden, false)
    assert.match(error.textContent, /不合法/)
    assert.match(error.textContent, /整数倍/)
    assert.equal(fixture.byRole('sunlight-analysis-status').textContent, '执行失败')
  } finally {
    fixture.unmount()
  }
})

test('计算日切换：默认窗口按规范日走；用户改过窗口后不被覆盖', () => {
  const fixture = mountPanel()
  try {
    const dateSelect = fixture.byRole('sunlight-analysis-date')
    assert.equal(dateSelect.value, 'winter')
    dateSelect.value = 'dahan'
    dateSelect.dispatch('change')
    assert.equal(fixture.state.get().month, 1)
    assert.equal(fixture.state.get().day, 20)
    assert.equal(fixture.byRole('sunlight-analysis-start').value, '08:00')
    assert.equal(fixture.byRole('sunlight-analysis-end').value, '16:00')

    // 用户改窗口 → windowCustomized；之后（M1 面板/命令）切日期不覆盖。
    const start = fixture.byRole('sunlight-analysis-start')
    start.value = '08:30'
    start.dispatch('change')
    fixture.state.set({ month: 12, day: 21 })
    assert.equal(fixture.byRole('sunlight-analysis-start').value, '08:30')
    assert.equal(fixture.byRole('sunlight-analysis-end').value, '16:00')
  } finally {
    fixture.unmount()
  }
})

test('结果过期：日期/参数/模型变化后显示"可能已过期"，再执行后消失', async () => {
  const fixture = mountPanel()
  try {
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () => fixture.byRole('sunlight-analysis-status').textContent === '已完成',
      '分析完成',
    )
    const stale = fixture.byRole('sunlight-analysis-stale')
    assert.equal(stale.hidden, true)

    fixture.state.set({ month: 6, day: 21 })
    assert.equal(stale.hidden, false, '计算日变化后结果应标记过期')

    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () => fixture.byRole('sunlight-analysis-status').textContent === '已完成',
      '再次分析完成',
    )
    assert.equal(stale.hidden, true)
  } finally {
    fixture.unmount()
  }
})

test('卸载：取消进行中的分析、清空云图、摘掉订阅与 colorbar', async () => {
  const gates = []
  const runner = createSunlightRunner({
    workerFactory: () => null,
    yieldToEventLoop: () => new Promise((resolve) => gates.push(resolve)),
  })
  const viewport = createFakeViewport()
  const fixture = mountPanel({ runner, viewport })
  fixture.byRole('sunlight-analysis-run').dispatch('click')
  await waitFor(() => gates.length > 0, 'inline 启动')
  fixture.unmount()
  while (gates.length > 0) gates.shift()()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(fixture.heatmap.stats().pointCount, 0)
  assert.equal(fixture.scene.children.length, 0)
  assert.equal(fixture.viewport.listenerCount, 0, '卸载后场景变更订阅应摘掉')
  assert.equal(findByClass(fixture.container, 'bio-viewport-colorbar').length, 0)
})

test('parseClockText：HH:MM / H:MM / 24:00 合法，其余返回 null', () => {
  assert.equal(parseClockText('08:00'), 480)
  assert.equal(parseClockText('8:05'), 485)
  assert.equal(parseClockText('24:00'), 1440)
  assert.equal(parseClockText('00:00'), 0)
  assert.equal(parseClockText('24:01'), null)
  assert.equal(parseClockText('25:00'), null)
  assert.equal(parseClockText('08:60'), null)
  assert.equal(parseClockText('0800'), null)
  assert.equal(parseClockText(''), null)
  assert.equal(parseClockText(null), null)
})

/* ── M3：规范判定 ─────────────────────────────────────────────── */

test('M3 判定：大寒日 + Ⅱ 区 → 达标；改气候区/标准日会重算判定（不重跑分析）', async () => {
  const fixture = mountPanel()
  try {
    // 切到大寒日（默认窗口自动变 08:00–16:00），再执行。
    const dateSelect = fixture.byRole('sunlight-analysis-date')
    dateSelect.value = 'dahan'
    dateSelect.dispatch('change')
    assert.equal(fixture.byRole('sunlight-analysis-start').value, '08:00')
    assert.equal(fixture.byRole('sunlight-analysis-end').value, '16:00')

    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () => fixture.byRole('sunlight-analysis-status').textContent === '已完成',
      '分析完成',
    )
    // 北京 Ⅱ 区、大寒日：480 分钟 ≥ 120 分钟 → 达标。
    assert.equal(fixture.root().dataset.verdict, 'pass')
    assert.equal(
      fixture.byRole('sunlight-analysis-compliance').textContent,
      '达标率 100.0%（4/4 达标）',
    )
    assert.equal(fixture.byRole('sunlight-analysis-threshold').textContent, '2.0 h（120 分钟）')
    assert.match(fixture.byRole('sunlight-analysis-verdict').textContent, /^达标：全部 4 个采样点/)
    assert.match(
      fixture.byRole('sunlight-analysis-judgment-note').textContent,
      /GB 50180-2018 4\.0\.9/,
    )
    // 无遮挡：整窗连续 = 48 个时刻 × 10 分钟。
    assert.equal(fixture.byRole('sunlight-analysis-continuous').textContent, '480 分钟')

    // 把气候区改成 Ⅴ 区：规范判定日变成冬至日 → 大寒日结果不能套阈值。
    const zone = fixture.byRole('sunlight-analysis-zone')
    zone.value = 'V'
    zone.dispatch('change')
    assert.equal(fixture.root().dataset.verdict, 'insufficient-data')
    assert.equal(
      fixture.byRole('sunlight-analysis-compliance').textContent,
      '数据不足（未判定）',
    )
    assert.match(fixture.byRole('sunlight-analysis-judgment-note').textContent, /冬至日/)
    // 判定重算不重跑分析：采样点数与摘要不变。
    assert.equal(fixture.byRole('sunlight-analysis-samples').textContent, '4')
    assert.equal(fixture.byRole('sunlight-analysis-mean').textContent, '480 分钟')

    // 切回冬至日（默认窗口 09:00–15:00）再执行：Ⅴ 区 1 h，360 分钟达标。
    dateSelect.value = 'winter'
    dateSelect.dispatch('change')
    assert.equal(fixture.byRole('sunlight-analysis-start').value, '09:00')
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () =>
        fixture.byRole('sunlight-analysis-status').textContent === '已完成' &&
        fixture.root().dataset.verdict === 'pass',
      '冬至日分析完成',
    )
    assert.equal(fixture.byRole('sunlight-analysis-threshold').textContent, '1.0 h（60 分钟）')
    assert.equal(fixture.byRole('sunlight-analysis-window').textContent, '360 分钟')

    // 勾选老年人居住建筑：冬至日阈值变 2 h（120 分钟）；360 分钟仍然达标。
    const elderly = fixture.byRole('sunlight-analysis-elderly')
    elderly.checked = true
    elderly.dispatch('change')
    assert.equal(fixture.state.get().elderly, true)
    assert.equal(fixture.byRole('sunlight-analysis-threshold').textContent, '2.0 h（120 分钟）')
    assert.match(fixture.byRole('sunlight-analysis-judgment-note').textContent, /老年人居住建筑/)
  } finally {
    fixture.unmount()
  }
})

test('M3 导出报告：一次下载 .md + .csv，内容与屏幕摘要同源', async () => {
  const fixture = mountPanel()
  try {
    const dateSelect = fixture.byRole('sunlight-analysis-date')
    dateSelect.value = 'dahan'
    dateSelect.dispatch('change')
    fixture.byRole('sunlight-analysis-run').dispatch('click')
    await waitFor(
      () => fixture.byRole('sunlight-analysis-status').textContent === '已完成',
      '分析完成',
    )
    assert.equal(fixture.byRole('sunlight-analysis-export').disabled, false)

    fixture.byRole('sunlight-analysis-export').dispatch('click')
    assert.equal(fixture.downloads.length, 2)
    const [markdownFile, csvFile] = fixture.downloads
    assert.equal(markdownFile.filename, '日照分析报告-北京-2024-01-20.md')
    assert.equal(csvFile.filename, '日照分析报告-北京-2024-01-20.csv')
    assert.match(markdownFile.mime, /markdown/)
    assert.match(csvFile.mime, /csv/)

    // 与屏幕摘要同源：同一份 result（4 点 / 480 分钟 / 达标）。
    assert.match(markdownFile.text, /^# 日照分析报告/)
    assert.match(markdownFile.text, /北京/)
    assert.match(markdownFile.text, /2024-01-20/)
    assert.match(markdownFile.text, /\| 采样点数 \| 4 \|/)
    assert.match(markdownFile.text, /480\.0 分钟/)
    assert.match(markdownFile.text, /达标率 \| 100\.0%/)
    assert.match(markdownFile.text, /不替代施工图审查/)
    assert.match(markdownFile.text, /当地民用时/)

    const csvLines = csvFile.text.trimEnd().split('\n')
    assert.equal(csvLines[0], 'x,y,z,minutes,compliant')
    assert.equal(csvLines.length, 5, '4 个采样点 + 表头')
    assert.ok(csvLines.slice(1).every((line) => line.endsWith(',1')), '全部达标')
    assert.match(
      fixture.byRole('sunlight-analysis-export-note').textContent,
      /已导出 .*\.md 与 .*\.csv/,
    )
    assert.equal(fixture.byRole('sunlight-analysis-status').textContent, '已导出')
  } finally {
    fixture.unmount()
  }
})

/* ── M2 场地联动：摘要里的遮挡体/高程/场地基准 ─────────────────── */

/** 假会话：只提供面板挂载时要读的一次结果。 */
function fakeSessionWith(record) {
  return {
    getLastRun: () => record,
    subscribe: () => () => {},
    running: false,
    run() {
      throw new Error('本测试不执行分析')
    },
    cancel() {},
    dispose() {},
  }
}

/** 一份带场地基准的结果记录（形状与 analysis-session 的 record 对齐）。 */
function recordWithSiteBasis(overrides = {}) {
  const minutes = new Float32Array([240, 120, 60])
  const positions = new Float32Array([
    -10, -10, 0,
    0, 0, 1000,
    10, 10, 2000,
  ])
  return {
    state: createViewerState().get(),
    window: { startMinutes: 540, endMinutes: 900, stepMinutes: 10, windowMinutes: 360 },
    meshes: [],
    samples: { count: 3 },
    sun: { count: 36 },
    mode: 'inline',
    fallbackReason: null,
    elapsedMs: 10,
    result: {
      mode: 'inline',
      minutes,
      hits: null,
      positions,
      windowMinutes: 360,
      startMinutes: 540,
      endMinutes: 900,
      stepMinutes: 10,
      sunDirectionCount: 36,
      aboveHorizonCount: 36,
      stats: { sampleCount: 3, mean: 140, min: 60, max: 240, sunDirectionCount: 36 },
      occluderBodyCount: 2,
      contextOccluderCount: 2,
      siteBasis: {
        linked: true,
        locationSource: 'site',
        trueNorthSource: 'site',
        terrain: { kind: 'elevation', elevation: 12000 },
        terrainText: '基准高程 12000.0 mm（12.00 m）',
        terrainApplied: true,
        elevationRange: { min: 12000, max: 12000 },
        contextOccluderCount: 2,
        occluderBodyCount: 2,
        lengthUnit: 'mm',
      },
      recordHits: false,
      hitSeriesCells: 0,
      lengthUnit: 'mm',
    },
    finishedAt: Date.now(),
    ...overrides,
  }
}

test('M2 场地联动：摘要写出遮挡体 N（其中周边标记 M）与场地高程，并给场地基准一行', () => {
  const runState = createViewerState({
    locationSource: 'site',
    trueNorthSource: 'site',
    trueNorthDeg: 30,
  })
  const record = recordWithSiteBasis({ state: runState.get() })
  const fixture = mountPanel({ state: runState, session: fakeSessionWith(record) })
  try {
    assert.match(fixture.byRole('sunlight-analysis-occluders').textContent, /2 个（其中周边标记 2 个）/)
    assert.match(fixture.byRole('sunlight-analysis-site-terrain').textContent, /12000\.0 mm/)
    const note = fixture.byRole('sunlight-analysis-site-basis')
    assert.equal(note.hidden, false)
    assert.match(note.textContent, /场地基准：真北 30\.00°/)
    assert.match(note.textContent, /基准高程 12000\.0 mm/)
    assert.match(note.textContent, /周边遮挡体 2 个/)
  } finally {
    fixture.unmount()
  }
})

test('M2 场地联动：没有 site 的旧结果不写场地基准（摘要保持原样）', () => {
  const record = recordWithSiteBasis()
  delete record.result.siteBasis
  delete record.result.contextOccluderCount
  const fixture = mountPanel({ session: fakeSessionWith(record) })
  try {
    assert.equal(fixture.byRole('sunlight-analysis-occluders').textContent, '2 个')
    assert.equal(fixture.byRole('sunlight-analysis-site-terrain').textContent, '—')
    assert.equal(fixture.byRole('sunlight-analysis-site-basis').hidden, true)
    assert.equal(fixture.byRole('sunlight-analysis-site-basis').textContent, '')
  } finally {
    fixture.unmount()
  }
})
