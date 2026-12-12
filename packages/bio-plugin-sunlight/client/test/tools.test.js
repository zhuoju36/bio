/**
 * `sunlight.*` 客户端 AI 工具（`client/tools.js`）的测试（M3）。
 *
 * 不依赖浏览器：状态用真的 `createViewerState()`，会话用真的
 * `createSunlightAnalysisSession()` + 假视口 + inline runner（workerFactory=null），
 * 所以"工具 → 会话 → 采样 → 判定 → 摘要/报告"整条链是端到端验证的。
 *
 * 钉住：
 *
 *  - 四个工具的注册名/命名空间/impact/参数 schema（`sunlight.*` 与手册一致）；
 *  - `get_state` 读场地/日期/判定条件与最近结果；
 *  - `set_city` 复用城市预设、经纬度越界被拒绝（不静默钳制）、未知城市可读报错；
 *  - `run_analysis` 在无网格/无会话时返回可读错误而不是抛；超预算返回
 *    `status:'running'` 而不是假完成；
 *  - `export_report` 返回 Markdown + CSV 文本，无结果时可读报错。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createSunlightAnalysisSession } from '../analysis-session.js'
import { createSunlightRunner } from '../analysis/runner.js'
import {
  SUNLIGHT_DEFAULT_RUN_BUDGET_MS,
  SUNLIGHT_TOOL_NAMES,
  createSunlightClientTools,
} from '../tools.js'
import { createViewerState } from '../viewer-state.js'

/** 4 顶点水平板（与 M2 面板测试同一几何）。 */
function floorSnapshot() {
  return {
    revision: 1,
    lengthUnit: 'm',
    meshes: [
      {
        bodyId: 'floor-1',
        positions: new Float32Array([-10, -10, 0, 10, -10, 0, 10, 10, 0, -10, 10, 0]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      },
    ],
  }
}

function createFakeViewport(snapshot = floorSnapshot()) {
  return {
    sceneMesh: () => snapshot,
  }
}

function createSession({ viewport = createFakeViewport(), state } = {}) {
  return createSunlightAnalysisSession({
    state,
    viewport,
    runner: createSunlightRunner({
      workerFactory: () => null,
      yieldToEventLoop: () => Promise.resolve(),
    }),
  })
}

function createFixture(options = {}) {
  const state = options.state ?? createViewerState()
  const session =
    options.session === undefined
      ? createSession({ state, viewport: options.viewport ?? createFakeViewport() })
      : options.session
  const tools = createSunlightClientTools({ state, session })
  const byName = new Map(tools.map((tool) => [tool.name, tool]))
  return { state, session, tools, byName }
}

async function call(byName, name, args) {
  const tool = byName.get(name)
  assert.ok(tool !== undefined, `没有注册工具 ${name}`)
  return tool.handler(args ?? {})
}

test('四个工具的注册名/命名空间/impact/参数 schema', () => {
  const { tools } = createFixture()
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [
      'sunlight.get_state',
      'sunlight.set_city',
      'sunlight.run_analysis',
      'sunlight.export_report',
    ],
  )
  for (const tool of tools) {
    assert.equal(tool.namespace, 'sunlight')
    assert.match(tool.name, /^sunlight\./)
    assert.equal(typeof tool.title, 'string')
    assert.ok(tool.description.length > 40)
    assert.ok(tool.parameters !== null && typeof tool.parameters === 'object')
  }
  const impacts = Object.fromEntries(tools.map((tool) => [tool.name, tool.impact]))
  assert.equal(impacts['sunlight.get_state'], 'read')
  assert.equal(impacts['sunlight.set_city'], 'reversible')
  assert.equal(impacts['sunlight.run_analysis'], 'reversible')
  assert.equal(impacts['sunlight.export_report'], 'read')

  const runTool = tools.find((tool) => tool.name === SUNLIGHT_TOOL_NAMES.runAnalysis)
  for (const key of ['dateType', 'start', 'end', 'stepMinutes', 'maxSamples', 'climateZone', 'isElderly', 'timeoutMs']) {
    assert.ok(key in runTool.parameters, `run_analysis 应有参数 ${key}`)
  }
  assert.deepEqual(runTool.parameters.dateType.enum, ['major-cold', 'winter-solstice'])
  // 口径必须写进描述（模型看的就是 description）。
  assert.match(runTool.description, /Z 向上/)
  assert.match(runTool.description, /当地民用时/)
  assert.match(runTool.description, /真太阳时/)
  assert.match(runTool.description, /120 s/)
  const setCity = tools.find((tool) => tool.name === SUNLIGHT_TOOL_NAMES.setCity)
  assert.match(setCity.description, /−90…90|−180…180|越界/)
})

test('get_state：场地/日期/判定条件/最近结果为 null', async () => {
  const { byName, state } = createFixture()
  const result = await call(byName, 'sunlight.get_state')
  assert.equal(result.ok, true)
  assert.equal(result.value.city.name, '北京')
  assert.equal(result.value.city.climateZone, 'II')
  assert.equal(result.value.city.latitude, 39.9)
  assert.equal(result.value.analysisDay.year, 2024)
  assert.equal(result.value.analysisDay.month, 12)
  assert.equal(result.value.analysisDay.day, 21)
  assert.equal(result.value.analysisDay.judgmentDateType, 'winter-solstice')
  assert.deepEqual(result.value.judgmentSettings, { climateZone: 'II', elderly: false })
  assert.equal(result.value.lastResult, null)
  assert.equal(result.value.hasSession, true)
  assert.match(result.value.coordinateFrame, /Z 向上/)
  assert.match(result.value.timeBasis, /真太阳时/)
  assert.equal(state.get().cityId, 'beijing')
})

test('set_city：城市预设带出经纬度/时区/气候区；自定义经纬度置 custom', async () => {
  const { byName, state } = createFixture()
  const shanghai = await call(byName, 'sunlight.set_city', { name: '上海' })
  assert.equal(shanghai.ok, true)
  assert.equal(state.get().cityId, 'shanghai')
  assert.equal(state.get().latitude, 31.23)
  assert.equal(state.get().climateZone, 'III')
  assert.equal(shanghai.value.city.name, '上海')

  // 英文名也认。
  const guangzhou = await call(byName, 'sunlight.set_city', { name: 'Guangzhou' })
  assert.equal(guangzhou.ok, true)
  assert.equal(state.get().cityId, 'guangzhou')
  assert.equal(state.get().climateZone, 'IV')

  // 直接给经纬度 → 自定义；气候区可显式给。
  const custom = await call(byName, 'sunlight.set_city', {
    latitude: -33.86,
    longitude: 151.2,
    trueNorthDeg: 20,
    climateZone: 'V',
  })
  assert.equal(custom.ok, true)
  assert.equal(state.get().cityId, 'custom')
  assert.equal(state.get().trueNorthDeg, 20)
  assert.equal(state.get().climateZone, 'V')
})

test('set_city：经纬度越界/未知城市/缺经纬度都返回可读错误（不抛、不钳制）', async () => {
  const { byName, state } = createFixture()
  const latitude = await call(byName, 'sunlight.set_city', { latitude: 91, longitude: 0 })
  assert.equal(latitude.ok, false)
  assert.match(latitude.error, /纬度必须落在 −90…90/)

  const longitude = await call(byName, 'sunlight.set_city', { latitude: 0, longitude: -181 })
  assert.equal(longitude.ok, false)
  assert.match(longitude.error, /经度必须落在 −180…180/)

  const unknown = await call(byName, 'sunlight.set_city', { name: '不存在的城市' })
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /没有找到城市/)
  assert.match(unknown.error, /北京/)

  const missing = await call(byName, 'sunlight.set_city', { latitude: 30 })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /latitude 与 longitude/)

  const badZone = await call(byName, 'sunlight.set_city', {
    latitude: 30,
    longitude: 120,
    climateZone: 'VIII',
  })
  assert.equal(badZone.ok, false)
  assert.match(badZone.error, /climateZone|建筑气候区划/)

  // 失败不写状态。
  assert.equal(state.get().cityId, 'beijing')
  assert.equal(state.get().latitude, 39.9)
})

test('run_analysis：无网格返回可读错误而不是抛', async () => {
  const viewport = createFakeViewport({ revision: 1, lengthUnit: 'm', meshes: [] })
  const { byName } = createFixture({ viewport })
  const result = await call(byName, 'sunlight.run_analysis', { dateType: 'major-cold' })
  assert.equal(result.ok, false)
  assert.match(result.error, /没有可分析的三角网格/)

  // 没有会话（旧宿主/未装配）：同样可读失败。
  const noSession = createSunlightClientTools({ state: createViewerState(), session: null })
  const noSessionResult = await noSession
    .find((tool) => tool.name === 'sunlight.run_analysis')
    .handler({})
  assert.equal(noSessionResult.ok, false)
  assert.match(noSessionResult.error, /没有累计日照分析会话/)

  // 无视口（session 自建时 viewport 为 null）也是可读错误。
  const emptySession = createSunlightAnalysisSession({
    state: createViewerState(),
    viewport: null,
    runner: createSunlightRunner({ workerFactory: () => null }),
  })
  const noViewport = createSunlightClientTools({ state: createViewerState(), session: emptySession })
  const noViewportResult = await noViewport
    .find((tool) => tool.name === 'sunlight.run_analysis')
    .handler({})
  assert.equal(noViewportResult.ok, false)
  assert.match(noViewportResult.error, /三维视口|api\.viewport/)
  emptySession.dispose()
})

test('run_analysis：大寒日 + Ⅱ 区 → 判定达标，摘要含阈值/达标率/连续日照', async () => {
  const { byName, state, session } = createFixture()
  const run = await call(byName, 'sunlight.run_analysis', {
    dateType: 'major-cold',
    climateZone: 'II',
    stepMinutes: 10,
    timeoutMs: 5000,
  })
  assert.equal(run.ok, true)
  assert.equal(run.value.status, 'done')
  assert.equal(run.value.mode, 'inline')
  assert.equal(run.value.sampleCount, 4)
  assert.equal(run.value.sunDirectionCount, 48)
  assert.equal(run.value.windowMinutes, 480)
  assert.deepEqual(run.value.window, { start: '08:00', end: '16:00' })
  assert.equal(run.value.thresholdMinutes, 120)
  assert.equal(run.value.verdict, 'pass')
  assert.equal(run.value.complianceRate, 1)
  assert.equal(run.value.compliantCount, 4)
  assert.equal(run.value.nonCompliantSampleCount, 0)
  assert.equal(run.value.minMinutes, 480)
  assert.equal(run.value.occluderBodyCount, 1)
  assert.equal(run.value.recordHits, true)
  assert.equal(run.value.worstContinuousMinutes, 480, '无遮挡时整窗连续')
  assert.match(run.value.basis, /GB 50180-2018 4\.0\.9/)
  assert.match(run.value.note, /不替代施工图审查/)
  assert.equal(run.value.budgetMs, 5000)
  assert.equal(typeof run.value.elapsedMs, 'number')
  assert.equal(SUNLIGHT_DEFAULT_RUN_BUDGET_MS, 120000)

  // 状态被写回（日期与气候区），面板与工具读同一份。
  assert.equal(state.get().month, 1)
  assert.equal(state.get().day, 20)
  assert.equal(state.get().climateZone, 'II')

  // 结果进了会话，get_state 能读到。
  assert.notEqual(session.getLastRun(), null)
  const stateAfter = await call(byName, 'sunlight.get_state')
  assert.equal(stateAfter.value.lastResult.status, 'done')
  assert.equal(stateAfter.value.lastResult.verdict, 'pass')
  assert.equal(stateAfter.value.lastResult.thresholdMinutes, 120)
})

test('run_analysis：冬至日 + Ⅱ 区 → 数据不足（不套大寒日阈值）', async () => {
  const { byName } = createFixture()
  const run = await call(byName, 'sunlight.run_analysis', {
    dateType: 'winter-solstice',
    climateZone: 'II',
    timeoutMs: 5000,
  })
  assert.equal(run.ok, true)
  assert.equal(run.value.verdict, 'insufficient-data')
  assert.equal(run.value.thresholdMinutes, null)
  assert.equal(run.value.complianceRate, null)
  assert.match(run.value.reason, /大寒日/)
})

test('run_analysis：超预算返回 status:"running"，不假装完成', async () => {
  // 会话永不结束：run 的 promise 一直挂着。
  const hungSession = {
    running: false,
    run: () => ({
      mode: 'worker',
      promise: new Promise(() => {}),
      cancel() {},
    }),
    getLastRun: () => null,
  }
  const tools = createSunlightClientTools({ state: createViewerState(), session: hungSession })
  const runTool = tools.find((tool) => tool.name === 'sunlight.run_analysis')
  const result = await runTool.handler({ dateType: 'major-cold', timeoutMs: 5 })
  assert.equal(result.ok, true)
  assert.equal(result.value.status, 'running')
  assert.equal(result.value.mode, 'worker')
  assert.equal(result.value.budgetMs, 5)
  assert.match(result.value.message, /不要重复启动/)
  assert.equal(result.value.thresholdMinutes, undefined, '没有结果时不能带判定字段')
})

test('run_analysis：参数不合法直接返回 issues，不启动分析', async () => {
  const { byName } = createFixture()
  const badStep = await call(byName, 'sunlight.run_analysis', { stepMinutes: 0 })
  assert.equal(badStep.ok, false)
  assert.match(badStep.error, /stepMinutes 必须是 1…60/)
  const badStepType = await call(byName, 'sunlight.run_analysis', { stepMinutes: 'ten' })
  assert.equal(badStepType.ok, false)
  assert.match(badStepType.error, /参数有误/)
  assert.ok(badStepType.issues.some((issue) => issue.includes('stepMinutes')))

  const badWindow = await call(byName, 'sunlight.run_analysis', {
    dateType: 'major-cold',
    start: '8:15',
    end: '16:00',
    stepMinutes: 10,
  })
  assert.equal(badWindow.ok, false)
  assert.match(badWindow.error, /整数倍|不合法/)

  const badTime = await call(byName, 'sunlight.run_analysis', { start: '25:00' })
  assert.equal(badTime.ok, false)
  assert.match(badTime.error, /HH:MM/)

  const badSamples = await call(byName, 'sunlight.run_analysis', { maxSamples: 0 })
  assert.equal(badSamples.ok, false)
  assert.match(badSamples.error, /maxSamples/)
})

test('export_report：无结果可读报错；有结果返回同源的 Markdown + CSV', async () => {
  const { byName, state } = createFixture()
  const before = await call(byName, 'sunlight.export_report', {})
  assert.equal(before.ok, false)
  assert.match(before.error, /还没有可导出的日照分析结果/)

  const run = await call(byName, 'sunlight.run_analysis', {
    dateType: 'major-cold',
    climateZone: 'II',
    timeoutMs: 5000,
  })
  assert.equal(run.ok, true)
  const exported = await call(byName, 'sunlight.export_report', { projectName: '工具导出项目' })
  assert.equal(exported.ok, true)
  const { markdown, csv, filenames, disclaimer } = exported.value
  assert.match(markdown, /^# 日照分析报告/)
  assert.match(markdown, /工具导出项目/)
  assert.match(markdown, /北京/)
  assert.match(markdown, /达标率 \| 100\.0%/)
  assert.match(markdown, /不替代施工图审查/)
  assert.equal(disclaimer, '本报告为计算摘要，不替代施工图审查/正式日照分析软件结论。')
  assert.equal(filenames.markdown, '日照分析报告-北京-2024-01-20.md')
  const lines = csv.trimEnd().split('\n')
  assert.equal(lines[0], 'x,y,z,minutes,compliant')
  assert.equal(lines.length, 5, '4 个采样点 + 表头')
  assert.match(exported.value.note, /不写服务器文件/)
  assert.equal(exported.value.sampleCount, 4)
  assert.equal(exported.value.verdict, 'pass')

  // 与屏幕摘要同源：报告里的统计值来自同一次运行（4 个点全部 480 分钟）。
  assert.match(markdown, /480\.0/)
  assert.equal(state.get().day, 20)
})
