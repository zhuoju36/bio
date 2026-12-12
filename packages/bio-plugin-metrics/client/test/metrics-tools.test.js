/**
 * `metrics.*` AI 客户端工具（`tools.js`）单测（ADR-0067 **M2 §5**）。
 *
 * 钉住的契约：
 *
 *  - 五条工具的名字/命名空间/impact/参数表/描述口径（AABB、净用地来自 site、边界判定）；
 *  - `get_kpis`：总量/净用地/FAR/密度/限高/达标状态/分业态/余量/口径；没有结果时
 *    返回 `{ok:false,error}`，**不抛**；
 *  - `diagnose_over_limit`：超限、未超限、未设置限值三种结论，且"无法判定"不被
 *    说成"达标"；
 *  - `save_snapshot`：只存会话快照（存储失败 → `{ok:false,error}`，不假装成功）；
 *  - `compare_snapshots`：默认 current vs 最新快照；`delta = a − b`；找不到 id 给
 *    可读 error 并列出可用 id，不抛；
 *  - `export_report`：三种格式都返回文本 + 文件名，**不落盘**；格式/ id 错误可读。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { computeMetrics } from '../metrics/index.js'
import { createSnapshotStore } from '../metrics-snapshots.js'
import { METRICS_TOOL_NAMES, createMetricsClientTools } from '../tools.js'

/** 内存 storage（localStorage 形状）。 */
function memoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    raw: (key) => map.get(key),
  }
}

/** 10 m × 10 m × 6 m 盒子；可调净用地与限值（同一组建筑、不同场地 → 不同 FAR）。 */
function metricsResult({ netArea = 200e6, constraints = { maxFar: 2, maxDensity: 0.6, maxHeight: 10000 } } = {}) {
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

function readyState(result, extra = {}) {
  return {
    status: 'ready',
    result,
    reason: null,
    warnings: result?.warnings ?? [],
    site: { bound: true, netArea: 200e6, cityName: '上海市' },
    revision: 1,
    ...extra,
  }
}

/** 假 live：固定状态；`recompute()` 可选地返回另一份状态（测"没有结果时自动重算"）。 */
function fakeLive(state, recomputeState = null) {
  return {
    getState: () => state,
    recompute: () => {
      if (recomputeState !== null) state = recomputeState
      return state
    },
  }
}

function toolsFor({ state, store } = {}) {
  const snapshots = store ?? createSnapshotStore({ storage: memoryStorage(), now: () => 1_700_000_000_000 })
  const live = fakeLive(state ?? readyState(metricsResult()))
  const tools = createMetricsClientTools({ live, snapshots })
  return {
    tools,
    snapshots,
    byName: Object.fromEntries(tools.map((tool) => [tool.name, tool])),
    call: (name, args) => tools.find((tool) => tool.name === name).handler(args ?? {}),
  }
}

test('五条工具：名字/命名空间/impact/参数表/描述口径', async () => {
  const { tools, byName } = toolsFor()
  assert.equal(tools.length, 5)
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'metrics.get_kpis',
      'metrics.diagnose_over_limit',
      'metrics.save_snapshot',
      'metrics.compare_snapshots',
      'metrics.export_report',
    ],
  )
  for (const tool of tools) {
    assert.equal(tool.namespace, 'metrics')
    assert.equal(typeof tool.title, 'string')
    assert.ok(tool.title.length > 0)
    assert.equal(typeof tool.handler, 'function')
  }

  assert.equal(byName[METRICS_TOOL_NAMES.getKpis].impact, 'read')
  assert.equal(byName[METRICS_TOOL_NAMES.diagnoseOverLimit].impact, 'read')
  assert.equal(byName[METRICS_TOOL_NAMES.saveSnapshot].impact, 'reversible')
  assert.equal(byName[METRICS_TOOL_NAMES.compareSnapshots].impact, 'read')
  assert.equal(byName[METRICS_TOOL_NAMES.exportReport].impact, 'read')

  // 参数表：export_report 的 format 必填且三选一；save/compare 的参数是可选字符串。
  assert.deepEqual(
    Object.keys(byName[METRICS_TOOL_NAMES.getKpis].parameters),
    [],
  )
  assert.deepEqual(
    Object.keys(byName[METRICS_TOOL_NAMES.diagnoseOverLimit].parameters),
    [],
  )
  const exportFormat = byName[METRICS_TOOL_NAMES.exportReport].parameters.format
  assert.equal(exportFormat.type, 'string')
  assert.equal(exportFormat.required, true)
  assert.deepEqual(exportFormat.enum, ['markdown', 'csv', 'html'])
  assert.equal(byName[METRICS_TOOL_NAMES.exportReport].parameters.snapshotId.required, undefined)
  assert.equal(byName[METRICS_TOOL_NAMES.saveSnapshot].parameters.label.required, undefined)
  assert.equal(byName[METRICS_TOOL_NAMES.compareSnapshots].parameters.a.required, undefined)

  // 描述必须把三条口径写给模型：AABB、净用地来自 site、边界判定。
  for (const tool of tools) {
    assert.match(tool.description, /AABB/)
  }
  assert.match(byName[METRICS_TOOL_NAMES.getKpis].description, /site\.context\.v1/)
  assert.match(byName[METRICS_TOOL_NAMES.getKpis].description, /当前值 > 限值/)
  assert.match(byName[METRICS_TOOL_NAMES.getKpis].description, /≤ 限值/)
  assert.match(byName[METRICS_TOOL_NAMES.exportReport].description, /不写服务器文件/)
  assert.match(byName[METRICS_TOOL_NAMES.saveSnapshot].description, /不写 geo 文档|不占撤销栈/)
})

test('get_kpis：总量/净用地/FAR/密度/限高/状态/分业态/余量/口径', async () => {
  const { call } = toolsFor()
  const outcome = await call(METRICS_TOOL_NAMES.getKpis)
  assert.equal(outcome.ok, true)
  const value = outcome.value

  assert.equal(value.status, 'ok')
  assert.equal(value.totals.grossArea, 200)
  assert.equal(value.totals.countedArea, 200)
  assert.equal(value.totals.baseArea, 100)
  assert.equal(value.totals.maxHeightM, 6)
  assert.equal(value.totals.units.inputLength, 'mm')

  assert.equal(value.site.netAreaM2, 200)
  assert.equal(value.site.netAreaMm2, 200e6)
  assert.equal(value.site.far, 1)
  assert.equal(value.site.density, 0.5)
  assert.equal(value.site.status, 'ok')
  assert.equal(value.site.netAreaSourceKind, 'site')
  assert.match(value.site.netAreaSource, /site\.context\.v1/)
  assert.deepEqual(value.site.constraints, {
    maxFar: 2,
    maxDensity: 0.6,
    maxHeightMm: 10000,
    maxHeightM: 10,
  })

  assert.deepEqual(value.byUseType, [
    { useType: '未分类', grossArea: 200, countedArea: 200, share: 1 },
  ])
  // 余量 = 限值 − 当前值（FAR 2−1=1；密度 0.6−0.5=0.1；高度 10−6=4）。
  assert.deepEqual(value.margins, { far: 1, density: 0.1, heightM: 4 })

  assert.equal(value.caliber.footprint, 'aabb-bbox')
  assert.equal(value.caliber.exact, false)
  assert.equal(value.caliber.areaMethod, 'estimated')
  assert.equal(value.caliber.netAreaSource, 'site')
  assert.match(value.caliber.footprintNote, /AABB/)
  assert.match(value.caliber.overLimitRule, /当前值 > 限值/)
  assert.ok(Array.isArray(value.warnings))
})

test('get_kpis：没有结果 → {ok:false,error} 可读，不抛；有一次重算机会', async () => {
  const idleLive = fakeLive({ status: 'no-viewport', result: null, reason: '视口未就绪（没有 sceneMesh）' })
  const snapshots = createSnapshotStore({ storage: memoryStorage() })
  const tools = createMetricsClientTools({ live: idleLive, snapshots })
  const outcome = await tools[0].handler({})
  assert.equal(outcome.ok, false)
  assert.match(outcome.error, /当前没有可用的指标结果/)
  assert.match(outcome.error, /no-viewport/)
  assert.match(outcome.error, /视口未就绪/)
  // 不返回一排 0 的"结果对象"。
  assert.equal(outcome.value, undefined)

  // 首次读没有结果 → 工具会重算一次；重算成功就用新结果。
  const recovering = fakeLive(
    { status: 'idle', result: null, reason: null },
    readyState(metricsResult()),
  )
  const recoveringTools = createMetricsClientTools({ live: recovering, snapshots })
  const recovered = await recoveringTools[0].handler({})
  assert.equal(recovered.ok, true)
  assert.equal(recovered.value.site.far, 1)
})

test('diagnose_over_limit：超限三项（当前值/限值/超出量/原因提示）', async () => {
  const state = readyState(
    metricsResult({ constraints: { maxFar: 0.5, maxDensity: 0.4, maxHeight: 5000 } }),
  )
  const { call } = toolsFor({ state })
  const outcome = await call(METRICS_TOOL_NAMES.diagnoseOverLimit)
  assert.equal(outcome.ok, true)
  const value = outcome.value

  assert.equal(value.overLimit, true)
  assert.equal(value.overCount, 3)
  assert.equal(value.items.length, 3)
  assert.equal(value.status, 'over')

  const far = value.checks.find((check) => check.key === 'far')
  assert.equal(far.status, 'over')
  assert.equal(far.current, 1)
  assert.equal(far.limit, 0.5)
  assert.equal(far.exceed, 0.5)
  assert.match(far.exceedText, /超出/)

  const density = value.checks.find((check) => check.key === 'density')
  assert.equal(density.current, 0.5)
  assert.equal(density.exceed, 0.1)
  assert.match(density.exceedText, /超出/)

  const height = value.checks.find((check) => check.key === 'height')
  assert.equal(height.current, 6)
  assert.equal(height.limit, 5)
  assert.equal(height.exceed, 1)

  assert.match(value.message, /超限 3 项/)
  assert.match(value.message, /容积率 FAR/)
  // 原因提示必须包含"AABB 估算会放大旋转体块基底"这一条。
  assert.ok(
    value.hints.some((hint) => /AABB 估算会放大旋转体块基底/.test(hint)),
    `hints 里要有 AABB 提示，实际 ${JSON.stringify(value.hints)}`,
  )
  assert.ok(value.hints.some((hint) => /参考层高/.test(hint)))
  assert.match(value.overLimitRule, /当前值 ≤ 限值/)
})

test('diagnose_over_limit：未超限明确说"未超限"；未设置限值/未绑用地不说成达标', async () => {
  const passing = toolsFor({
    state: readyState(metricsResult({ constraints: { maxFar: 5, maxDensity: 0.9, maxHeight: 50000 } })),
  })
  const passed = await passing.call(METRICS_TOOL_NAMES.diagnoseOverLimit)
  assert.equal(passed.ok, true)
  assert.equal(passed.value.overLimit, false)
  assert.equal(passed.value.overCount, 0)
  assert.match(passed.value.message, /^未超限/)
  assert.deepEqual(passed.value.hints, [])
  assert.equal(passed.value.items.length, 0)

  // 未设置任何限值：不能说"未超限"（判定依据不存在）。
  const unset = toolsFor({ state: readyState(metricsResult({ constraints: {} })) })
  const unsetOutcome = await unset.call(METRICS_TOOL_NAMES.diagnoseOverLimit)
  assert.equal(unsetOutcome.ok, true)
  assert.equal(unsetOutcome.value.overLimit, null)
  assert.match(unsetOutcome.value.message, /未设置规划限值/)
  assert.doesNotMatch(unsetOutcome.value.message, /^未超限/)
  for (const check of unsetOutcome.value.checks) {
    assert.equal(check.status, 'not-set')
  }

  // 未绑定用地红线但设了限值：FAR/密度 unavailable（说明原因），高度仍可判定 → false，
  // 但消息必须写清哪几项没法判定。
  const base = metricsResult({ constraints: { maxFar: 5, maxDensity: 0.9, maxHeight: 50000 } })
  const unbound = toolsFor({
    state: readyState({
      ...base,
      site: {
        ...base.site,
        netArea: null,
        netAreaMm2: null,
        far: null,
        density: null,
        status: 'unbound',
        farOverLimit: null,
        densityOverLimit: null,
      },
    }),
  })
  const unboundOutcome = await unbound.call(METRICS_TOOL_NAMES.diagnoseOverLimit)
  // 高度可判定且达标 → overLimit false；但 FAR/密度不可判定，消息必须写清。
  assert.equal(unboundOutcome.value.overLimit, false)
  const unavailable = unboundOutcome.value.checks.filter(
    (check) => check.status === 'unavailable',
  )
  assert.equal(unavailable.length, 2)
  assert.match(unavailable[0].reason, /未绑定用地红线/)
  assert.match(unboundOutcome.value.message, /已判定的 1 项未超限/)
  assert.match(unboundOutcome.value.message, /不可判定/)
})

test('save_snapshot：存会话快照并返回 id/摘要；存储失败返回可读 error', async () => {
  const { call, snapshots } = toolsFor()
  const outcome = await call(METRICS_TOOL_NAMES.saveSnapshot, { label: '方案 A' })
  assert.equal(outcome.ok, true)
  const value = outcome.value
  assert.match(value.id, /^snap-/)
  assert.equal(value.label, '方案 A')
  assert.match(value.takenAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(value.count, 1)
  assert.equal(value.max, 10)
  assert.equal(value.evicted, null)
  assert.equal(value.source, 'session-localStorage')
  assert.equal(value.summary.far, 1)
  assert.equal(value.summary.density, 0.5)
  assert.equal(value.summary.maxHeightM, 6)
  assert.equal(snapshots.list().length, 1)

  // 省略 label → 自动命名（不是空字符串）。
  const auto = await call(METRICS_TOOL_NAMES.saveSnapshot)
  assert.equal(auto.ok, true)
  assert.equal(auto.value.label, '方案 2')

  // 存储不可用：错误可读，不抛、不假装成功。
  const broken = createMetricsClientTools({
    live: fakeLive(readyState(metricsResult())),
    snapshots: {
      ...createSnapshotStore({ storage: memoryStorage() }),
      save: () => ({ ok: false, reason: '写入快照存储失败（可能额度已满）' }),
      list: () => [],
      get: () => null,
      max: 10,
    },
  })
  const failed = await broken[2].handler({})
  assert.equal(failed.ok, false)
  assert.match(failed.error, /快照保存失败/)
  assert.match(failed.error, /额度/)

  // 参数类型错误 → 参数有误（不发请求、不落盘）。
  const badArgs = await call(METRICS_TOOL_NAMES.saveSnapshot, { label: 42 })
  assert.equal(badArgs.ok, false)
  assert.match(badArgs.error, /参数有误/)
})

test('compare_snapshots：默认 current vs 最新快照；delta = a − b；找不到 id 可读', async () => {
  const store = createSnapshotStore({ storage: memoryStorage(), now: () => 1_700_000_000_000 })
  // 快照 = 净用地 200 m²（FAR 1.00）；当前 = 净用地 400 m²（FAR 0.50）。
  const savedByStore = store.save(metricsResult({ netArea: 200e6 }), '方案 A')
  assert.equal(savedByStore.ok, true)
  const saved = { ok: true, value: { id: savedByStore.snapshot.id, label: '方案 A' } }
  const { call, byName } = toolsFor({
    state: readyState(metricsResult({ netArea: 400e6 })),
    store,
  })

  const comparison = await call(METRICS_TOOL_NAMES.compareSnapshots)
  assert.equal(comparison.ok, true)
  const value = comparison.value
  assert.equal(value.a.kind, 'current')
  assert.equal(value.a.id, null)
  assert.equal(value.b.kind, 'snapshot')
  assert.equal(value.b.id, saved.value.id)
  assert.equal(value.b.label, '方案 A')
  // 差值 = a − b = 当前 − 快照：FAR 0.50 − 1.00 = −0.50；密度 25% − 50% = −0.25。
  assert.equal(value.deltas.far, -0.5)
  assert.equal(value.deltas.density, -0.25)
  assert.equal(value.deltas.grossArea, 0)
  assert.equal(value.rows.find((row) => row.metric === '容积率 FAR').deltaText, '-0.50')
  assert.equal(value.rows.find((row) => row.metric === '建筑密度').deltaText, '-25.0%')
  // 状态行没有数值差（—）。
  assert.equal(value.rows.find((row) => row.metric === '达标状态').deltaText, '—')
  assert.match(value.note, /delta = a − b/)
  assert.deepEqual(value.statusChange, { from: 'ok', to: 'ok' })

  // 显式 a=快照 id、b=current：符号反过来（+0.50）。
  const reversed = await call(METRICS_TOOL_NAMES.compareSnapshots, {
    a: saved.value.id,
    b: 'current',
  })
  assert.equal(reversed.ok, true)
  assert.equal(reversed.value.deltas.far, 0.5)
  assert.equal(reversed.value.rows[0].deltaText, '+0.50')

  // 找不到 id：可读 error + 列出可用 id，不抛。
  const missing = await call(METRICS_TOOL_NAMES.compareSnapshots, { a: 'snap-nope' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /找不到快照 id "snap-nope"/)
  assert.match(missing.error, new RegExp(saved.value.id))

  // 两侧是同一份快照：拒绝而不是给一行 0 的假差异。
  const same = await call(METRICS_TOOL_NAMES.compareSnapshots, {
    a: saved.value.id,
    b: saved.value.id,
  })
  assert.equal(same.ok, false)
  assert.match(same.error, /同一份快照/)

  // 没有任何快照：默认 b 退回 current，但 a=current 与 b=current 同源 → 可读错误。
  const empty = createMetricsClientTools({
    live: fakeLive(readyState(metricsResult())),
    snapshots: createSnapshotStore({ storage: memoryStorage() }),
  })
  const emptyOutcome = await empty[3].handler({})
  assert.equal(emptyOutcome.ok, false)
  assert.match(emptyOutcome.error, /还没有任何快照/)
  assert.match(emptyOutcome.error, /metrics\.save_snapshot/)

  // 显式两侧都给 current：拒绝，而不是给一行 0 的假差异。
  const bothCurrent = await call(METRICS_TOOL_NAMES.compareSnapshots, {
    a: 'current',
    b: 'current',
  })
  assert.equal(bothCurrent.ok, false)
  assert.match(bothCurrent.error, /都是 current/)

  // 参数类型错误。
  const badArgs = await byName[METRICS_TOOL_NAMES.compareSnapshots].handler({ a: 1 })
  assert.equal(badArgs.ok, false)
  assert.match(badArgs.error, /参数有误/)
})

test('export_report：三种格式都返回文本 + 文件名，不落盘；快照导出与错误可读', async () => {
  const { call, byName, snapshots } = toolsFor()
  const saved = await call(METRICS_TOOL_NAMES.saveSnapshot, { label: '方案 A' })
  const snapshotId = saved.value.id

  const markdown = await call(METRICS_TOOL_NAMES.exportReport, { format: 'markdown' })
  assert.equal(markdown.ok, true)
  assert.equal(markdown.value.format, 'markdown')
  assert.match(markdown.value.fileName, /^经济技术指标-上海市-\d{8}\.md$/)
  assert.equal(markdown.value.mime, 'text/markdown;charset=utf-8')
  assert.ok(markdown.value.bytes > 0)
  assert.equal(markdown.value.source, 'current')
  assert.match(markdown.value.content, /^# 经济技术指标表/)
  assert.match(markdown.value.content, /容积率 FAR \| 1\.00/)
  assert.match(markdown.value.content, /快照清单/)
  assert.match(markdown.value.note, /不落盘/)

  const csv = await call(METRICS_TOOL_NAMES.exportReport, { format: 'csv' })
  assert.equal(csv.ok, true)
  assert.match(csv.value.fileName, /\.csv$/)
  assert.equal(csv.value.content.split('\n')[0], 'metric,value,unit,limit,status')
  assert.doesNotMatch(csv.value.content, /^\ufeff/, '工具返回的正文不带 BOM')

  const html = await call(METRICS_TOOL_NAMES.exportReport, { format: 'html' })
  assert.equal(html.ok, true)
  assert.match(html.value.fileName, /\.html$/)
  assert.match(html.value.content, /^<!doctype html>/)
  assert.match(html.value.content, /计算摘要，不替代报建\/审查/)
  assert.doesNotMatch(html.value.content, /https?:\/\//i)

  // 指定快照导出：source/snapshotId 如实标注。
  const fromSnapshot = await call(METRICS_TOOL_NAMES.exportReport, {
    format: 'markdown',
    snapshotId,
  })
  assert.equal(fromSnapshot.ok, true)
  assert.equal(fromSnapshot.value.source, 'snapshot')
  assert.equal(fromSnapshot.value.snapshotId, snapshotId)

  // 找不到快照 id。
  const missing = await call(METRICS_TOOL_NAMES.exportReport, {
    format: 'markdown',
    snapshotId: 'snap-nope',
  })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /找不到快照 id/)
  assert.match(missing.error, new RegExp(snapshotId))

  // 非法格式：参数表 enum 拦下（参数有误），不进入生成。
  const badFormat = await byName[METRICS_TOOL_NAMES.exportReport].handler({ format: 'pdf' })
  assert.equal(badFormat.ok, false)
  assert.match(badFormat.error, /参数有误/)
  assert.match(badFormat.error, /markdown \/ csv \/ html/)

  // 缺少必填 format。
  const noFormat = await byName[METRICS_TOOL_NAMES.exportReport].handler({})
  assert.equal(noFormat.ok, false)
  assert.match(noFormat.error, /format：必填/)

  // 没有当前结果且没有 snapshotId → 可读错误。
  const idle = createMetricsClientTools({
    live: fakeLive({ status: 'no-mesh', result: null, reason: '无网格' }),
    snapshots,
  })
  const noResult = await idle[4].handler({ format: 'markdown' })
  assert.equal(noResult.ok, false)
  assert.match(noResult.error, /当前没有可用的指标结果/)
})

test('handler 把异常变成 {ok:false}（不把异常抛给模型循环）', async () => {
  // 先放一条快照：否则 compare_snapshots 会走"还没有任何快照"的早退分支。
  const snapshots = createSnapshotStore({ storage: memoryStorage(), now: () => 1 })
  assert.equal(snapshots.save(metricsResult(), '基线').ok, true)
  const tools = createMetricsClientTools({
    live: {
      getState() {
        throw new Error('viewport exploded')
      },
      recompute() {
        throw new Error('viewport exploded')
      },
    },
    snapshots,
  })
  for (const tool of tools) {
    const outcome = await tool.handler({ format: 'markdown' })
    assert.equal(outcome.ok, false)
    assert.match(outcome.error, /执行 metrics\./)
    assert.match(outcome.error, /viewport exploded/)
  }
})
