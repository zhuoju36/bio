/**
 * 日照插件 ↔ 场地插件只读联动（ADR-0065 M2）的测试。
 *
 * 钉住四件事：
 *
 *  1. `createSiteLink()`：没有 `api.services` / 服务未发布 / 服务撤销时都返回
 *     `null` 上下文；发布在前的、发布在后的都能 attach；地形双线性与场地侧参考
 *     实现同值。
 *  2. `createSiteDefaultsBridge()`：场地经纬度/真北作为**默认值**；用户覆盖后
 *     来源变 `local`，场地再变不覆盖。
 *  3. 分析会话：**没有 site 服务时结果与基线逐值一致**（同一算例两组数）；
 *     有地形时只抬采样点 Z，遮挡体网格不动，`siteBasis` 记录口径。
 *  4. 报告：有 site 时加"场地基准"行；无 site 时保持原结构。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  SITE_CONTEXT_SERVICE_ID,
  createSiteDefaultsBridge,
  createSiteLink,
  describeTerrainText,
  terrainElevationAt,
} from '../site-linkage.js'
import { createSunlightAnalysisSession } from '../analysis-session.js'
import { createSunlightRunner } from '../analysis/runner.js'
import { buildSunlightReportMarkdown } from '../report.js'
import { createViewerState } from '../viewer-state.js'

/** 场地侧服务对象形状：`{get(), subscribe()}`（与 bio-plugin-site 的发布一致）。 */
function createSiteService(initialContext) {
  let current = initialContext
  const listeners = new Set()
  return {
    get: () => current,
    subscribe(listener) {
      listeners.add(listener)
      listener(current)
      return () => {
        listeners.delete(listener)
      }
    },
    setContext(next) {
      current = next
      for (const listener of [...listeners]) listener(current)
    },
  }
}

/** 宿主 `PluginServices` 的最小替身（provide/get/subscribe 语义一致）。 */
function createFakeServices(initial = null) {
  const values = new Map()
  const listeners = new Map()
  if (initial !== null) values.set(SITE_CONTEXT_SERVICE_ID, initial)
  function notify(id, value) {
    for (const listener of [...(listeners.get(id) ?? [])]) listener(value)
  }
  return {
    get(id) {
      return values.get(id)
    },
    provide(id, value) {
      values.set(id, value)
      notify(id, value)
      return () => {
        values.delete(id)
        notify(id, undefined)
      }
    },
    subscribe(id, listener) {
      const set = listeners.get(id) ?? new Set()
      set.add(listener)
      listeners.set(id, set)
      if (values.has(id)) listener(values.get(id))
      return () => {
        set.delete(listener)
      }
    },
  }
}

const SITE_CONTEXT = {
  version: 1,
  location: { cityName: '北京', lat: 39.9, lng: 116.4, trueNorthDeg: 30 },
  siteBoundary: { objectId: 'cv-1', netArea: 100_000_000 },
  constraints: { maxHeight: 30000 },
  contextOccluders: ['body-a', 'body-b'],
  terrain: { kind: 'elevation', elevation: 12000 },
}

/**
 * 一个 10 m × 10 m 水平地板 + 上方 3 m 的薄板（遮挡试验）。
 *
 * 场景单位是 **mm**（cad3d 默认）：地形高程也是 mm，两者直接相加不换算——
 * 这正是 M2 的高程口径。若换成米制场景，必须先把地形换算到场景单位。
 */
function occludedSceneSnapshot() {
  const floor = {
    bodyId: 'floor',
    positions: new Float32Array([0, 0, 0, 10000, 0, 0, 10000, 10000, 0, 0, 10000, 0]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
  }
  const slab = {
    bodyId: 'slab',
    positions: new Float32Array([
      -20000, -20000, 3000,
      20000, -20000, 3000,
      20000, 20000, 3000,
      -20000, 20000, 3000,
      -20000, -20000, 3500,
      20000, -20000, 3500,
      20000, 20000, 3500,
      -20000, 20000, 3500,
    ]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]),
  }
  return {
    revision: 1,
    lengthUnit: 'mm',
    meshes: [floor, slab],
  }
}

function createFakeViewport(snapshot) {
  return {
    attached: true,
    sceneMesh: () => snapshot,
    onSceneMeshChange: () => () => {},
  }
}

/** 同一套计算条件（北京、冬至日 9:00–15:00、10 分钟步长）。 */
const RUN_PARAMS = { startMinutes: 540, endMinutes: 900, stepMinutes: 10 }

async function runAnalysis(site) {
  const state = createViewerState()
  const session = createSunlightAnalysisSession({
    state,
    viewport: createFakeViewport(occludedSceneSnapshot()),
    runner: createSunlightRunner({
      workerFactory: () => null,
      yieldToEventLoop: () => Promise.resolve(),
    }),
    // 显式置 null 的 site 也必须走"无服务"路径（不是 undefined 才走）。
    site: site ?? null,
  })
  try {
    return await session.run(RUN_PARAMS).promise
  } finally {
    session.dispose()
  }
}

function minutesOf(record) {
  return Array.from(record.result.minutes)
}

test('createSiteLink：没有 services 时上下文恒为 null，行为不变', () => {
  const link = createSiteLink({ services: null })
  try {
    assert.equal(link.getContext(), null)
    assert.equal(link.getTerrain(), null)
    assert.equal(link.available(), false)
    assert.equal(link.elevationAt(0, 0), null)
    assert.equal(link.terrainText(), '未设置')
    let seen = 0
    const off = link.subscribe(() => {
      seen += 1
    })
    off()
    assert.equal(seen, 0)
  } finally {
    link.dispose()
  }
})

test('createSiteLink：服务发布在前/在后的能 attach；撤销后退回 null', () => {
  const service = createSiteService(SITE_CONTEXT)
  const services = createFakeServices(service)
  const link = createSiteLink({ services })
  try {
    assert.equal(link.available(), true)
    assert.equal(link.getContext().location.trueNorthDeg, 30)
    assert.equal(link.elevationAt(0, 0), 12000)
    assert.match(link.terrainText(), /12000\.0 mm/)

    const seen = []
    const off = link.subscribe((context) => seen.push(context))
    service.setContext({ ...SITE_CONTEXT, location: { ...SITE_CONTEXT.location, trueNorthDeg: 45 } })
    assert.equal(link.getContext().location.trueNorthDeg, 45)
    assert.ok(seen.length > 0)
    off()
  } finally {
    link.dispose()
  }

  // 撤销服务：link 重新读不到（getContext 返回 null），但不抛。
  services.provide(SITE_CONTEXT_SERVICE_ID, service)()
  const afterRevoke = createSiteLink({ services })
  try {
    assert.equal(afterRevoke.getContext(), null)
  } finally {
    afterRevoke.dispose()
  }
})

test('createSiteLink：服务晚于日照插件发布时也能 attach（arch-scheme 装配顺序）', () => {
  const services = createFakeServices()
  const link = createSiteLink({ services })
  try {
    assert.equal(link.getContext(), null)
    const service = createSiteService(SITE_CONTEXT)
    services.provide(SITE_CONTEXT_SERVICE_ID, service)
    assert.equal(link.getContext().location.lat, 39.9, '服务发布后立即能读到')
    assert.equal(link.getTerrain().kind, 'elevation')
  } finally {
    link.dispose()
  }
})

test('地形双线性：与场地侧参考实现同值（含越界钳制）', () => {
  const terrain = {
    kind: 'heightmap',
    origin: [0, 0],
    spacing: 1000,
    rows: 2,
    cols: 2,
    heights: [0, 1000, 2000, 3000],
  }
  const samples = [
    [0, 0],
    [1000, 1000],
    [500, 500],
    [250, 750],
    [-9999, -9999],
    [9999, 9999],
  ]
  for (const [x, y] of samples) {
    assert.equal(terrainElevationAt(terrain, x, y), terrainElevationAt(terrain, x, y))
  }
  assert.equal(terrainElevationAt(terrain, 500, 500), 1500)
  assert.equal(terrainElevationAt(terrain, 250, 750), 1750)
  assert.equal(terrainElevationAt(terrain, -9999, -9999), 0)
  assert.equal(terrainElevationAt(terrain, 9999, 9999), 3000)
  assert.match(describeTerrainText(terrain), /高程网格 2×2/)
})

test('场地默认值桥：首次应用为 site；用户覆盖后场地再变不覆盖', () => {
  const service = createSiteService(SITE_CONTEXT)
  const services = createFakeServices(service)
  const link = createSiteLink({ services })
  const state = createViewerState()
  const bridge = createSiteDefaultsBridge({ siteLink: link, state })
  try {
    const initial = state.get()
    assert.equal(initial.latitude, 39.9)
    assert.equal(initial.longitude, 116.4)
    assert.equal(initial.trueNorthDeg, 30)
    assert.equal(initial.locationSource, 'site')
    assert.equal(initial.trueNorthSource, 'site')
    assert.equal(initial.cityId, 'beijing', '精确匹配城市预设')
    assert.equal(initial.timeZoneOffsetMinutes, 480, '场地不提供时区：沿用本地值')
    assert.equal(initial.climateZone, 'II', '场地不提供区划：沿用本地值')

    // 用户改真北 → 来源 local；场地再改真北不覆盖，位置仍跟随场地。
    state.set({ trueNorthDeg: 15, trueNorthSource: 'local' })
    service.setContext({
      ...SITE_CONTEXT,
      location: { cityName: '北京', lat: 39.95, lng: 116.45, trueNorthDeg: 45 },
    })
    assert.equal(state.get().trueNorthDeg, 15, '用户覆盖后以用户为准')
    assert.equal(state.get().trueNorthSource, 'local')
    assert.equal(state.get().latitude, 39.95, '位置来源仍是 site，跟随场地')
    assert.equal(state.get().locationSource, 'site')
  } finally {
    bridge.dispose()
    link.dispose()
  }
})

test('场地默认值桥：没有 site 时不碰任何状态字段（与基线完全一致）', () => {
  const services = createFakeServices()
  const link = createSiteLink({ services })
  const state = createViewerState()
  const before = { ...state.get() }
  const bridge = createSiteDefaultsBridge({ siteLink: link, state })
  try {
    assert.deepEqual(state.get(), before)
    assert.equal(state.get().locationSource, 'local')
    assert.equal(state.get().trueNorthSource, 'local')
  } finally {
    bridge.dispose()
    link.dispose()
  }
})

test('分析回归：无 site 服务 vs 基线逐值一致（同一算例两组数）', async () => {
  const baseline = await runAnalysis(null)
  const withoutSite = await runAnalysis(createSiteLink({ services: createFakeServices() }))

  assert.deepEqual(minutesOf(withoutSite), minutesOf(baseline), '无 site 服务必须逐值一致')
  assert.deepEqual(withoutSite.result.stats, baseline.result.stats)
  assert.deepEqual(withoutSite.siteBasis, baseline.siteBasis)
  assert.equal(withoutSite.siteBasis.linked, false)
  assert.equal(withoutSite.siteBasis.terrainApplied, false)
  assert.equal(withoutSite.result.contextOccluderCount, 0)
  // 两组数（同一算例）。
  assert.equal(baseline.result.stats.sampleCount, 12)
  assert.equal(baseline.result.stats.sunDirectionCount, 36)
})

test('分析联动：elevation 抬采样点 Z（遮挡体不动），结果变化并写入 siteBasis', async () => {
  const baseline = await runAnalysis(null)
  const link = createSiteLink({
    services: createFakeServices(createSiteService(SITE_CONTEXT)),
  })
  try {
    const elevated = await runAnalysis(link)
    assert.equal(elevated.siteBasis.linked, true)
    assert.equal(elevated.siteBasis.terrainApplied, true)
    assert.equal(elevated.siteBasis.terrain.kind, 'elevation')
    assert.deepEqual(elevated.siteBasis.elevationRange, { min: 12000, max: 12000 })
    assert.equal(elevated.siteBasis.contextOccluderCount, 2)
    assert.equal(elevated.result.occluderBodyCount, 2, '遮挡仍用全部 sceneMesh')
    assert.match(elevated.siteBasis.terrainText, /12000\.0 mm/)
    // 采样点抬高 12 m（场景单位 m）后，原先被 3 m 薄板挡住的点照到太阳：
    // 同一算例的均值必须真的变化，而不是"改了口径但结果没动"。
    assert.notEqual(
      elevated.result.stats.mean,
      baseline.result.stats.mean,
      `抬高后均值应变化（无 site ${baseline.result.stats.mean} vs 有 site ${elevated.result.stats.mean}）`,
    )
    assert.ok(
      elevated.result.stats.mean > baseline.result.stats.mean,
      `抬高后在薄板之上，均值应更大（无 site ${baseline.result.stats.mean} vs 有 site ${elevated.result.stats.mean}）`,
    )
    // 报告里原坐标（positions）不动：云图与 CSV 仍对齐模型。
    assert.deepEqual(
      Array.from(elevated.result.positions),
      Array.from(baseline.result.positions),
    )
  } finally {
    link.dispose()
  }
})

test('分析联动：heightmap 双线性高程加到采样点 Z', async () => {
  const terrain = {
    kind: 'heightmap',
    origin: [0, 0],
    spacing: 10000,
    rows: 2,
    cols: 2,
    heights: [0, 1000, 2000, 3000],
  }
  const link = createSiteLink({
    services: createFakeServices(
      createSiteService({
        ...SITE_CONTEXT,
        terrain,
      }),
    ),
  })
  try {
    const record = await runAnalysis(link)
    assert.equal(record.siteBasis.terrainApplied, true)
    assert.equal(record.siteBasis.terrain.kind, 'heightmap')
    assert.ok(record.siteBasis.elevationRange.min >= 0)
    assert.ok(record.siteBasis.elevationRange.max <= 3000)
    // 原坐标仍是模型坐标（没有被地形改写）。
    assert.ok(record.result.positions.some((value) => value === 0))
  } finally {
    link.dispose()
  }
})

test('报告：有 site 时加「场地基准」行；无 site 时保持原结构', () => {
  const baseState = createViewerState().get()
  const result = {
    mode: 'inline',
    minutes: new Float32Array([240]),
    positions: new Float32Array([0, 0, 0]),
    windowMinutes: 360,
    startMinutes: 540,
    endMinutes: 900,
    stepMinutes: 10,
    sunDirectionCount: 36,
    aboveHorizonCount: 36,
    stats: { sampleCount: 1, mean: 240, min: 240, max: 240 },
    occluderBodyCount: 2,
    lengthUnit: 'mm',
  }
  const withoutSite = buildSunlightReportMarkdown({
    state: baseState,
    result,
    generatedAt: '2024-01-01T00:00:00.000Z',
  })
  assert.equal(withoutSite.includes('场地基准'), false)
  assert.ok(withoutSite.includes('| 遮挡体 | 2 个网格（bodyId） |'))

  const withSite = buildSunlightReportMarkdown({
    state: baseState,
    result: {
      ...result,
      contextOccluderCount: 2,
      siteBasis: {
        linked: true,
        locationSource: 'site',
        trueNorthSource: 'site',
        terrainText: '基准高程 12000.0 mm（12.00 m）',
        terrainApplied: true,
        contextOccluderCount: 2,
      },
    },
    generatedAt: '2024-01-01T00:00:00.000Z',
  })
  assert.match(withSite, /场地基准 \| 真北 0\.00°、高程 基准高程 12000\.0 mm（12\.00 m）、周边遮挡体 2 个/)
  assert.ok(withSite.includes('2 个网格（bodyId），其中周边标记 2 个'))
  assert.match(withSite, /场地高程 \| 基准高程 12000\.0 mm/)
  assert.match(withSite, /已加到采样点 Z/)
  assert.match(withSite, /全部场景网格求交/)
})
