/**
 * 「指标看板」（`metrics-dashboard.js`）的 DOM 语义测试（ADR-0067 M1 §3）。
 *
 * 两档替身，各钉各的口径：
 *
 *  - **真实引擎 + 真实 `metrics-live`**：从假视口快照一路算到面板，证明"屏幕
 *    上的数就是引擎结果"（汇总、状态灯、约束、脚注全链路）；
 *  - **真实引擎 + 注入状态**：分业态表需要两个业态，而 M1 的采集器一律给
 *    「未分类」，所以直接注入一份 `computeMetrics` 结果，只测**渲染**。
 *
 * 钉住的断言：
 *
 *  - 正常：总建面 / 计容 / 基底 / 密度 / FAR / 最高高度 / 建筑数量全部按引擎值；
 *  - `unbound`：灰灯 + "未绑定用地红线" + FAR/密度 `—`（不显示 `0.00`）；
 *  - `over`：红灯 + 限值行 `.is-over` + 引擎 warnings 原文（超限项红色）；
 *  - 分业态：每个业态一行，占比来自引擎 `share`；
 *  - 脚注：必须出现"建筑轮廓取自包围盒（估算）"、`methods.exact`、净用地来源；
 *  - 没有视口：显示"视口未就绪"，**不显示 0 值**（没有任何 `0.0 m²`）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/index.js'
import { createMetricsLive } from '../metrics-live.js'
import {
  METRICS_PANEL_ID,
  METRICS_ROLES,
  METRICS_STATUS_TEXT,
  createMetricsDashboardPanel,
} from '../metrics-dashboard.js'
import { createStubDocument, findByData } from './dom-stub.js'

const PANEL_CONTEXT = {
  workspaceId: null,
  flash() {},
  region() {
    throw new Error('指标看板没有声明区域')
  },
  setData() {},
}

/** 面板容器与 `data-role` 取值助手（每个测试一个独立 DOM）。 */
function mountPanel(live) {
  const doc = createStubDocument()
  const container = doc.createElement('div')
  const panel = createMetricsDashboardPanel({ live })
  const unmount = panel.mount(container, PANEL_CONTEXT)
  const element = (role) => findByData(container, 'role', role)[0]
  return {
    container,
    panel,
    unmount,
    element,
    text(role) {
      const node = element(role)
      return node === undefined ? '' : node.textContent
    },
    panelText() {
      return container.textContent
    },
  }
}

/** 1 个 body：10 m × 10 m × 6 m 的盒子。 */
function boxSnapshot({ bodyId = 'body-1', height = 6000, xy = 10000 } = {}) {
  return {
    revision: 1,
    lengthUnit: 'mm',
    meshes: [
      {
        bodyId,
        positions: new Float32Array([
          0, 0, 0,
          xy, 0, 0,
          xy, xy, 0,
          0, xy, 0,
          0, 0, height,
          xy, 0, height,
          xy, xy, height,
          0, xy, height,
        ]),
        indices: new Uint32Array([0, 1, 2]),
      },
    ],
  }
}

/** 假视口：固定快照 + 可手动触发的变更订阅。 */
function fakeViewport(snapshot) {
  const listeners = new Set()
  let current = snapshot
  return {
    sceneMesh: () => current,
    onSceneMeshChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setSnapshot(next) {
      current = next
    },
    emit() {
      for (const listener of [...listeners]) listener({ revision: 2, kinds: ['geometry'] })
    },
    listenerCount: () => listeners.size,
  }
}

/** 假服务注册表：`subscribe` 在已发布时立即回调一次（与 PluginServices 同口径）。 */
function fakeServices(initial = new Map()) {
  const values = new Map(initial)
  const listeners = new Map()
  return {
    get: (id) => values.get(id),
    subscribe(id, listener) {
      let set = listeners.get(id)
      if (set === undefined) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener)
      if (values.has(id)) listener(values.get(id))
      return () => set.delete(listener)
    },
    publish(id, value) {
      values.set(id, value)
      for (const listener of [...(listeners.get(id) ?? [])]) listener(value)
    },
    listenerCount: (id) => listeners.get(id)?.size ?? 0,
  }
}

/** 200 m² 净用地（mm²）。 */
const SITE_200_M2 = {
  version: 1,
  location: { lat: 31.23, lng: 121.47, trueNorthDeg: 0 },
  siteBoundary: { objectId: 'cv-1', netArea: 200e6 },
  constraints: { maxFar: 2, maxDensity: 0.6, maxHeight: 10000 },
}

test('正常：汇总/状态灯/约束/脚注全部来自引擎结果', () => {
  const viewport = fakeViewport(boxSnapshot())
  const services = fakeServices(new Map([['site.context.v1', SITE_200_M2]]))
  const live = createMetricsLive({ viewport, services })
  const ui = mountPanel(live)
  try {
    assert.equal(ui.panel.id, METRICS_PANEL_ID)
    assert.equal(ui.panel.slot, 'right')
    assert.equal(ui.panel.group, 'analysis')

    const state = live.getState()
    assert.equal(state.result.totals.grossArea, 200)
    assert.equal(ui.text(METRICS_ROLES.gross), '200.0 m²')
    assert.equal(ui.text(METRICS_ROLES.counted), '200.0 m²')
    assert.equal(ui.text(METRICS_ROLES.base), '100.0 m²')
    assert.equal(ui.text(METRICS_ROLES.density), '50.0%')
    assert.equal(ui.text(METRICS_ROLES.far), '1.00')
    assert.equal(ui.text(METRICS_ROLES.maxHeight), '6.0 m')
    assert.equal(ui.text(METRICS_ROLES.buildingCount), '1 栋')

    // 状态灯：达标（绿）
    const status = ui.element(METRICS_ROLES.status)
    assert.equal(status.dataset.state, 'ok')
    assert.equal(status.textContent, METRICS_STATUS_TEXT.ok)
    assert.match(status.className, /\bis-ok\b/)

    // 约束区：净用地 + 三个限值
    assert.equal(ui.text(METRICS_ROLES.netArea), '200.0 m²')
    assert.equal(ui.text(METRICS_ROLES.limitFar), '2.00')
    assert.equal(ui.text(METRICS_ROLES.limitDensity), '60.0%')
    assert.equal(ui.text(METRICS_ROLES.limitHeight), '10.0 m')
    // 引擎的"估算口径"warning 必须原样出现（M1 的输入永远是估算）。
    assert.equal(ui.element(METRICS_ROLES.warnings).hidden, false)
    assert.match(ui.text(METRICS_ROLES.warnings), /未切分楼层/)
    assert.match(ui.text(METRICS_ROLES.warnings), /estimated/)

    // 分业态：M1 只有一个「未分类」
    assert.match(ui.text(METRICS_ROLES.byUse), /未分类/)
    assert.match(ui.text(METRICS_ROLES.byUse), /200\.0 m²/)
    assert.match(ui.text(METRICS_ROLES.byUse), /100\.0%/)

    // 脚注：口径不许被抹掉
    const note = ui.text(METRICS_ROLES.sourceNote)
    assert.match(note, /建筑轮廓取自包围盒（估算）/)
    assert.match(note, /净用地来源：场地/)
    assert.match(note, /methods\.exact：false/)
    assert.match(note, /rectilinear-sweep/)
    assert.match(note, /估算（estimated/)
    assert.match(note, /单位：输入 mm/)
    // 不可用原因隐藏
    assert.equal(ui.element(METRICS_ROLES.notice).hidden, true)
  } finally {
    ui.unmount()
  }
})

test('unbound：灰灯 + "未绑定用地红线"，FAR/密度是 — 而不是 0', () => {
  const viewport = fakeViewport(boxSnapshot())
  const live = createMetricsLive({ viewport, services: null })
  const ui = mountPanel(live)
  try {
    const status = ui.element(METRICS_ROLES.status)
    assert.equal(status.dataset.state, 'unbound')
    assert.equal(status.textContent, METRICS_STATUS_TEXT.unbound)
    assert.match(status.textContent, /未绑定用地红线/)
    assert.match(status.className, /\bis-unbound\b/)

    assert.equal(ui.text(METRICS_ROLES.far), '—')
    assert.equal(ui.text(METRICS_ROLES.density), '—')
    assert.equal(ui.text(METRICS_ROLES.netArea), '—')
    assert.match(ui.text(METRICS_ROLES.sourceNote), /净用地来源：未绑定/)
    // 有建筑 → 建筑指标照常显示（只有场地相关的不可用）
    assert.equal(ui.text(METRICS_ROLES.gross), '200.0 m²')
    assert.equal(ui.text(METRICS_ROLES.limitFar), '未设置')
  } finally {
    ui.unmount()
  }
})

test('over：红灯 + 限值行/超限 warning 红色 + 引擎文案原文', () => {
  const viewport = fakeViewport(boxSnapshot())
  const services = fakeServices(
    new Map([
      [
        'site.context.v1',
        {
          ...SITE_200_M2,
          // 三项全部超限：FAR 1.0 > 0.5、密度 50% > 40%、高度 6 m > 5 m
          constraints: { maxFar: 0.5, maxDensity: 0.4, maxHeight: 5000 },
        },
      ],
    ]),
  )
  const live = createMetricsLive({ viewport, services })
  const ui = mountPanel(live)
  try {
    const status = ui.element(METRICS_ROLES.status)
    assert.equal(status.dataset.state, 'over')
    assert.equal(status.textContent, METRICS_STATUS_TEXT.over)
    assert.match(status.className, /\bis-over\b/)

    assert.match(ui.text(METRICS_ROLES.limitFar), /0\.50（超限）/)
    assert.match(ui.text(METRICS_ROLES.limitDensity), /40\.0%（超限）/)
    assert.match(ui.text(METRICS_ROLES.limitHeight), /5\.0 m（超限）/)
    assert.match(ui.element(METRICS_ROLES.limitFar).parentNode.className, /\bis-over\b/)
    assert.match(ui.element(METRICS_ROLES.far).parentNode.className, /\bis-over\b/)

    const warnings = ui.element(METRICS_ROLES.warnings)
    assert.equal(warnings.hidden, false)
    const text = warnings.textContent
    assert.match(text, /容积率 1\.00 超过规划上限 0\.50/)
    assert.match(text, /建筑密度 50\.0% 超过规划上限 40\.0%/)
    assert.match(text, /最高建筑高度 6\.0 m 超过规划限高 5\.0 m/)
    // 超限项红色：含"超过"的条目必须带 .is-over；口径类 warning 不标红。
    const overItems = warnings.children.filter((item) => /超过/.test(item.textContent))
    assert.equal(overItems.length, 3)
    for (const item of overItems) assert.match(item.className, /\bis-over\b/)
  } finally {
    ui.unmount()
  }
})

test('分业态：真实引擎结果注入 → 每个业态一行，占比来自引擎 share', () => {
  const computed = computeMetrics({
    buildings: [
      // 住宅：20 m × 10 m × 3 m → 1 层 × 200 m² = 200 m²
      {
        id: 'res',
        useType: '住宅',
        height: 3000,
        footprint: [
          [0, 0],
          [20000, 0],
          [20000, 10000],
          [0, 10000],
        ],
      },
      // 办公：10 m × 10 m × 6 m → 2 层 × 100 m² = 200 m²
      {
        id: 'office',
        useType: '办公',
        height: 6000,
        footprint: [
          [30000, 0],
          [40000, 0],
          [40000, 10000],
          [30000, 10000],
        ],
      },
    ],
    site: { netArea: 1000e6, constraints: { maxFar: 3 } },
  })
  assert.equal(computed.ok, true)
  assert.equal(computed.totals.grossArea, 400)
  assert.equal(computed.totals.countedArea, 400)

  const state = {
    status: 'ready',
    result: computed,
    reason: null,
    warnings: computed.warnings,
    inputWarnings: [],
    site: { bound: true, netArea: 1000e6, source: 'site', hasServices: true, serviceId: 'site.context.v1' },
    meshCount: 2,
    skippedCount: 0,
    buildingCount: 2,
    methods: computed.methods,
    footprintMethod: 'aabb-bbox',
    computeCount: 1,
    lastComputedAt: 0,
    revision: 1,
  }
  const live = {
    getState: () => state,
    subscribe: () => () => {},
    activate: () => state,
    deactivate() {},
  }
  const ui = mountPanel(live)
  try {
    const table = ui.element(METRICS_ROLES.byUse)
    const rows = table.children[1].children
    assert.equal(rows.length, 2, '两个业态两行')
    assert.match(rows[0].textContent, /住宅/)
    assert.match(rows[0].textContent, /200\.0 m²/)
    assert.match(rows[0].textContent, /50\.0%/)
    assert.match(rows[1].textContent, /办公/)
    assert.match(rows[1].textContent, /50\.0%/)
    // 占比合计 100%（引擎 share 口径）
    assert.equal(computed.byUseType.reduce((sum, group) => sum + group.share, 0), 1)
  } finally {
    ui.unmount()
  }
})

test('没有视口：显示"视口未就绪"，不把 0 值当指标', () => {
  const live = createMetricsLive({ viewport: null, services: null })
  const ui = mountPanel(live)
  try {
    const state = live.getState()
    assert.equal(state.status, 'no-viewport')
    assert.equal(state.result, null, '没有结果就绝不给结果对象')
    assert.equal(ui.element(METRICS_ROLES.status).textContent, '视口未就绪')
    assert.match(ui.element(METRICS_ROLES.notice).textContent, /api\.viewport|sceneMesh/)
    assert.equal(ui.element(METRICS_ROLES.notice).hidden, false)

    for (const role of [
      METRICS_ROLES.gross,
      METRICS_ROLES.counted,
      METRICS_ROLES.base,
      METRICS_ROLES.far,
      METRICS_ROLES.density,
      METRICS_ROLES.maxHeight,
      METRICS_ROLES.buildingCount,
    ]) {
      assert.equal(ui.text(role), '—', `${role} 必须是 — 而不是 0`)
    }
    const byUseBody = ui.element(METRICS_ROLES.byUse).children[1]
    assert.equal(byUseBody.textContent, '—')
    assert.match(ui.text(METRICS_ROLES.sourceNote), /methods\.exact：未计算/)
    assert.doesNotMatch(ui.panelText(), /\b0\.0 m²/, '整块面板都不许出现 0.0 m²')
    assert.doesNotMatch(ui.panelText(), /\b0\.00\b/)
  } finally {
    ui.unmount()
  }
})

test('卸载：退订 live 并让面板停止刷新（DOM 冻结在最后一帧）', () => {
  const viewport = fakeViewport(boxSnapshot())
  const live = createMetricsLive({ viewport, services: null })
  const ui = mountPanel(live)
  const before = ui.text(METRICS_ROLES.gross)
  assert.equal(before, '200.0 m²')
  assert.equal(viewport.listenerCount(), 1, '面板挂载期间订阅着视口变更')

  ui.unmount()
  assert.equal(viewport.listenerCount(), 0, '面板卸载必须退订视口变更')
  viewport.setSnapshot(boxSnapshot({ height: 12000 }))
  viewport.emit()
  assert.equal(live.hasPending(), false, '卸载不能留下 pending 重算')
  assert.equal(ui.text(METRICS_ROLES.gross), before, '卸载后不再刷新')
})
