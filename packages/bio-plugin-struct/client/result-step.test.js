/**
 * 「结果步 / 阶次」纯函数的单元测试（`node --test`）。
 *
 * 钉住的决策点：
 *
 *  1. 时程帧数 = `displacements.length`；被截断（`truncated`）时**没有**可画帧；
 *  2. 工况类型 → 可选步数：线性静力 1 步、时程 `steps+1` 步、非线性 1 步
 *     且带「仅末态」原因；模态走阶次；
 *  3. 选项标签：时程带 `t = k×dt`，静力是「第 1 步（终态）」；
 *  4. 非法下拉值不落到 store。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseStepValue,
  stepAvailability,
  stepTimeText,
  timeHistoryFrameCount,
  timeHistoryFramesOf,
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

const BUCKLING = {
  factors: [3.1, 8.2],
  modes: [[1], [2]],
  referenceCase: '恒载',
}

test('stepAvailability：按当前工况类型给出阶次/步，不再用结果视图门控', () => {
  assert.deepEqual(stepAvailability({ caseType: 'modal', modal: MODAL }), {
    kind: 'mode',
    modeKind: 'modal',
    count: 2,
    reason: null,
  })
  const none = stepAvailability({ caseType: 'modal', modal: null })
  assert.equal(none.kind, 'mode')
  assert.equal(none.modeKind, 'modal')
  assert.equal(none.count, 0)
  assert.match(none.reason, /没有模态数据/)

  assert.deepEqual(stepAvailability({ caseType: 'buckling', buckling: BUCKLING }), {
    kind: 'mode',
    modeKind: 'buckling',
    count: 2,
    reason: null,
  })
  const noBuckling = stepAvailability({ caseType: 'buckling', buckling: null })
  assert.equal(noBuckling.kind, 'mode')
  assert.equal(noBuckling.modeKind, 'buckling')
  assert.equal(noBuckling.count, 0)
  assert.match(noBuckling.reason, /没有屈曲模态数据/)

  assert.deepEqual(
    stepAvailability({
      caseType: 'modal',
      modal: MODAL,
    }),
    {
      kind: 'mode',
      modeKind: 'modal',
      count: 2,
      reason: null,
    },
    '内力视图里也应按当前模态工况给出阶次，选中后再切回变形视图',
  )
})

test('stepAvailability：时程工况按帧数；截断 / 缺结果给可操作原因', () => {
  const time = stepAvailability({
    caseType: 'time-history',
    timeHistory: HISTORY['时程'],
  })
  assert.deepEqual(time, { kind: 'time', modeKind: null, count: 3, reason: null })

  const missing = stepAvailability({
    caseType: 'time-history',
    timeHistory: null,
  })
  assert.equal(missing.count, 0)
  assert.match(missing.reason, /没有时程结果/)

  const truncated = stepAvailability({
    caseType: 'time-history',
    timeHistory: { dt: 0.01, steps: 500, truncated: true, truncatedReason: '数据过大（3 MB）' },
  })
  assert.equal(truncated.kind, 'time')
  assert.equal(truncated.count, 0)
  assert.equal(truncated.reason, '数据过大（3 MB）')

  const truncatedNoReason = stepAvailability({
    caseType: 'time-history',
    timeHistory: { dt: 0.01, steps: 500, truncated: true },
  })
  assert.match(truncatedNoReason.reason, /时程结果过大/)
})

test('stepAvailability：标准非线性静力有逐荷载步时列步；缺省/截断退回末态并说明', () => {
  const nonlinearSteps = {
    stepCount: 2,
    steps: [
      { loadFactor: 0.25, iterations: 1, displacements: [0.001] },
      { loadFactor: 0.5, iterations: 2, displacements: [0.002] },
    ],
  }
  assert.deepEqual(
    stepAvailability({ caseType: 'nonlinear-static', nonlinearSteps }),
    { kind: 'nonlinear', modeKind: null, count: 2, reason: null },
  )
  const missing = stepAvailability({ caseType: 'nonlinear-static' })
  assert.equal(missing.kind, 'static')
  assert.equal(missing.count, 1)
  assert.match(missing.reason, /逐荷载步位移/)

  const truncated = stepAvailability({
    caseType: 'nonlinear-static',
    nonlinearSteps: { stepCount: 2, truncated: true, truncatedReason: '超过体积上限' },
  })
  assert.equal(truncated.kind, 'static')
  assert.equal(truncated.count, 1)
  assert.equal(truncated.reason, '超过体积上限')
})

test('stepAvailability：线性静力 1 步（无原因）；非线性 1 步 + 仅末态原因', () => {
  assert.deepEqual(stepAvailability({ caseType: 'linear-static' }), {
    kind: 'static',
    modeKind: null,
    count: 1,
    reason: null,
  })
  for (const caseType of ['nonlinear-static', 'arc-length', 'p-delta', 'pushover']) {
    const availability = stepAvailability({ caseType })
    assert.equal(availability.kind, 'static')
    assert.equal(availability.count, 1, `${caseType} 只有末态`)
    assert.match(availability.reason, /只导出末态位移/)
  }
  const staged = stepAvailability({ caseType: 'staged-construction' })
  assert.equal(staged.count, 1)
  assert.match(staged.reason, /施工阶段/)
})

test('stepAvailability：静力工况在任意结果视图都能列出终态', () => {
  assert.deepEqual(
    stepAvailability({ caseType: 'linear-static' }),
    { kind: 'static', modeKind: null, count: 1, reason: null },
  )
})

/* ──────────────────────────── 选项 ──────────────────────────── */

test('parseStepValue：只接受 1 起整数；空串/0/负数/小数/非字符串忽略', () => {
  assert.equal(parseStepValue('1'), 1)
  assert.equal(parseStepValue(' 12 '), 12)
  for (const bad of ['', '0', '-1', '1.5', 'abc', null, undefined, 2]) {
    assert.equal(parseStepValue(bad), null)
  }
})
