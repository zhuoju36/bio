/**
 * 「结果步 / 阶次」纯函数的单元测试（`node --test`）。
 *
 * 钉住的决策点：
 *
 *  1. `timeHistories` 的读侧归一化：缺 `displacements` 是**合法**（体积保护），
 *     空对象 / 非对象 → `null`；
 *  2. 时程帧数 = `displacements.length`；被截断（`truncated`）时**没有**可画帧；
 *  3. 工况类型 → 可选步数：线性静力 1 步、时程 `steps+1` 步、非线性 1 步
 *     且带「仅末态」原因；模态走阶次；内力/应力视图禁用并说明；
 *  4. 选项标签：时程带 `t = k×dt`，静力是「第 1 步（终态）」；
 *  5. 非法下拉值不落到 store。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  normalizeTimeHistories,
  parseStepValue,
  stepAvailability,
  stepOptionsOf,
  stepTimeText,
  timeHistoryFrameCount,
  timeHistoryFramesOf,
  timeHistoryOf,
} from './result-step.js'

const HISTORY = {
  时程: {
    caseName: '时程',
    dt: 0.01,
    steps: 2,
    displacements: [
      [0, 0, 0],
      [0.001, 0, 0],
      [0.002, 0, 0],
    ],
    peak: { displacements: [0.002, 0, 0] },
  },
}

const MODAL = {
  frequencies: [8.2, 3.417],
  modes: [[1], [2]],
  converged: true,
}

/* ────────────────────────────── 归一化 ────────────────────────────── */

test('normalizeTimeHistories：保留合法条目；空/非对象返回 null', () => {
  assert.equal(normalizeTimeHistories(undefined), null)
  assert.equal(normalizeTimeHistories(null), null)
  assert.equal(normalizeTimeHistories([]), null)
  assert.equal(normalizeTimeHistories({}), null)
  assert.equal(normalizeTimeHistories({ 时程: 'bad' }), null)

  const normalized = normalizeTimeHistories(HISTORY)
  assert.ok(normalized !== null)
  const entry = normalized['时程']
  assert.equal(entry.dt, 0.01)
  assert.equal(entry.steps, 2)
  assert.equal(entry.displacements.length, 3)
  // 畸形帧被丢掉；空帧表不会让整条历史消失（仍可只有 peak）。
  const mixed = normalizeTimeHistories({
    时程: { dt: 0.01, steps: 1, displacements: [[1], 'bad', null], peak: {} },
  })
  assert.equal(mixed['时程'].displacements.length, 1, '非数组帧被过滤')
})

test('normalizeTimeHistories：缺 displacements（截断）仍保留 dt/steps/peak 与原因', () => {
  const normalized = normalizeTimeHistories({
    时程: { dt: 0.02, steps: 500, truncated: true, truncatedReason: '过大', peak: { displacements: [1] } },
  })
  const entry = normalized['时程']
  assert.equal(entry.truncated, true)
  assert.equal(entry.truncatedReason, '过大')
  assert.equal(entry.displacements, undefined)
  assert.equal(timeHistoryFrameCount(entry), 501, '帧数仍按 steps+1 说明请求了多少步')
  assert.equal(timeHistoryFramesOf(entry), null, '截断时没有可画帧')
})

test('timeHistoryOf：按工况名取；缺名字/坏表返回 null', () => {
  const map = normalizeTimeHistories(HISTORY)
  assert.equal(timeHistoryOf(map, '时程')?.dt, 0.01)
  assert.equal(timeHistoryOf(map, '恒载'), null)
  assert.equal(timeHistoryOf(map, ''), null)
  assert.equal(timeHistoryOf(map, undefined), null)
  assert.equal(timeHistoryOf(null, '时程'), null)
})

test('timeHistoryFrameCount / timeHistoryFramesOf / stepTimeText', () => {
  const history = HISTORY['时程']
  assert.equal(timeHistoryFrameCount(history), 3)
  assert.equal(timeHistoryFramesOf(history).length, 3)
  assert.equal(stepTimeText(history, 0), '0')
  assert.equal(stepTimeText(history, 1), '0.01')
  assert.equal(stepTimeText(history, 2), '0.02')
  assert.equal(stepTimeText({ dt: 0.0025 }, 2), '0.005', '最多 3 位小数')
  assert.equal(stepTimeText(null, 1), '')
})

/* ──────────────────────────── 可用性 ──────────────────────────── */

test('stepAvailability：振型视图 = 模态阶次；没有 modal 时禁用并给原因', () => {
  const ok = stepAvailability({ resultView: 'mode', modal: MODAL })
  assert.deepEqual(ok, { kind: 'mode', count: 2, reason: null })
  const none = stepAvailability({ resultView: 'mode', modal: null })
  assert.equal(none.count, 0)
  assert.match(none.reason, /没有模态数据/)
})

test('stepAvailability：时程工况按帧数；截断 / 缺结果给可操作原因', () => {
  const time = stepAvailability({
    resultView: 'deformation',
    caseType: 'time-history',
    timeHistory: HISTORY['时程'],
  })
  assert.deepEqual(time, { kind: 'time', count: 3, reason: null })

  const missing = stepAvailability({
    resultView: 'deformation',
    caseType: 'time-history',
    timeHistory: null,
  })
  assert.equal(missing.count, 0)
  assert.match(missing.reason, /没有时程结果/)

  const truncated = stepAvailability({
    resultView: 'deformation',
    caseType: 'time-history',
    timeHistory: { dt: 0.01, steps: 500, truncated: true, truncatedReason: '数据过大（3 MB）' },
  })
  assert.equal(truncated.count, 0)
  assert.equal(truncated.reason, '数据过大（3 MB）')

  const truncatedNoReason = stepAvailability({
    resultView: 'deformation',
    caseType: 'time-history',
    timeHistory: { dt: 0.01, steps: 500, truncated: true },
  })
  assert.match(truncatedNoReason.reason, /时程结果过大/)
})

test('stepAvailability：文档还没到时，只要当前工况有逐帧历史就按时程处理（求解先于快照）', () => {
  const availability = stepAvailability({
    resultView: 'deformation',
    caseType: null,
    timeHistory: HISTORY['时程'],
  })
  assert.deepEqual(availability, { kind: 'time', count: 3, reason: null })
})

test('stepAvailability：线性静力 1 步（无原因）；非线性 1 步 + 仅末态原因', () => {
  assert.deepEqual(
    stepAvailability({ resultView: 'deformation', caseType: 'linear-static' }),
    { kind: 'static', count: 1, reason: null },
  )
  for (const caseType of ['nonlinear-static', 'arc-length', 'p-delta', 'pushover']) {
    const availability = stepAvailability({ resultView: 'deformation', caseType })
    assert.equal(availability.count, 1, `${caseType} 只有末态`)
    assert.match(availability.reason, /只导出末态位移/)
  }
  const staged = stepAvailability({ resultView: 'deformation', caseType: 'staged-construction' })
  assert.equal(staged.count, 1)
  assert.match(staged.reason, /施工阶段/)
})

test('stepAvailability：模态工况在变形视图要引导去振型；非变形/振型视图禁用', () => {
  const modalCase = stepAvailability({ resultView: 'deformation', caseType: 'modal' })
  assert.equal(modalCase.count, 0)
  assert.match(modalCase.reason, /振型/)

  for (const view of ['none', 'momentY', 'stress']) {
    const availability = stepAvailability({ resultView: view, caseType: 'linear-static' })
    assert.equal(availability.kind, 'none')
    assert.equal(availability.count, 0)
    assert.match(availability.reason, /变形与振型/)
  }
})

/* ──────────────────────────── 选项 ──────────────────────────── */

test('stepOptionsOf：时程选项带 t；静力单步；无选项时为空', () => {
  const time = stepAvailability({
    resultView: 'deformation',
    caseType: 'time-history',
    timeHistory: HISTORY['时程'],
  })
  assert.deepEqual(stepOptionsOf(time, { timeHistory: HISTORY['时程'] }), [
    { value: '1', label: '第 1 步 · t = 0 s' },
    { value: '2', label: '第 2 步 · t = 0.01 s' },
    { value: '3', label: '第 3 步 · t = 0.02 s' },
  ])

  const staticStep = stepAvailability({ resultView: 'deformation', caseType: 'linear-static' })
  assert.deepEqual(stepOptionsOf(staticStep), [{ value: '1', label: '第 1 步（终态）' }])

  const none = stepAvailability({ resultView: 'deformation', caseType: 'time-history', timeHistory: null })
  assert.deepEqual(stepOptionsOf(none), [])

  const modal = stepAvailability({ resultView: 'mode', modal: MODAL })
  const modalOptions = stepOptionsOf(modal, { modal: MODAL })
  assert.equal(modalOptions.length, 2)
  assert.match(modalOptions[0].label, /第 1 阶/)
})

test('parseStepValue：只接受 1 起整数；空串/0/负数/小数/非字符串忽略', () => {
  assert.equal(parseStepValue('1'), 1)
  assert.equal(parseStepValue(' 12 '), 12)
  for (const bad of ['', '0', '-1', '1.5', 'abc', null, undefined, 2]) {
    assert.equal(parseStepValue(bad), null)
  }
})
