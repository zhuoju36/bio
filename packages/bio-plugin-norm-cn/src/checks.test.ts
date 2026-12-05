import assert from 'node:assert/strict'
import { test } from 'node:test'

import { newGuid } from '@building-in-one/bio-sdk'
import { FORMAT_VERSION_V8, runChecks } from '@building-in-one/bio-struct-analysis'
import type {
  AnalysisModel,
  CheckContext,
  MetricResult,
  MetricSkip,
  MetricValue,
  ProjectDocumentV8,
  SolveResult,
} from '@building-in-one/bio-struct-analysis'

import {
  FRAME_DRIFT_RATIO_CHECK_ID,
  FRAME_DRIFT_RATIO_CRITERION,
  FRAME_DRIFT_RATIO_LIMIT,
  FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR,
  GB50011_CODE,
  GB50011_CODE_VERSION,
  GB50011_PROVISION,
  STOREY_DRIFT_RATIO_METRIC_ID,
  storeyDriftRatioLimitCheck,
} from './checks.ts'

/**
 * 参考判据的决策点：
 *
 *  - 三态齐全，且 `MetricSkip` → `skipped`（原因原样带出）；
 *  - 边界是「≤」：恰好 1/550 判**通过**；
 *  - 没有指标时给**一条**整体 `skipped`（不是什么都不给，更不是通过）；
 *  - 每层 × 每工况一条，`target` 与 `caseName` 分开。
 *
 * 全部用**手工指标**：这里验的是判据口径，不是多高层的指标算法
 * （后者在 `bio-plugin-struct-multistory`）。而且一律经 `runChecks` 执行，
 * 顺带证明本 spec 的产出满足契约的执行边界。
 */

/* ─────────────────────────── 夹具 ─────────────────────────── */

function blankDocument(): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION_V8,
    guid: newGuid(),
    name: '规范判据测试',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: true },
    },
  }
}

const MODEL: AnalysisModel = { dofs: 6, nodes: [], elements: [] }

const RESULT: SolveResult = {
  cases: {},
  combinations: {},
  statuses: {},
  problems: {},
  provenance: {
    solverId: 'test-solver',
    solverVersion: '0.0.0',
    inputHash: 'deadbeef',
    elementTypes: [],
    timestamp: '2026-11-20T00:00:00+08:00',
  },
}

/** 指标按 id 分发；认不出的 id 返回空数组（与真实编排层一致）。 */
function contextWith(metrics: readonly MetricResult[]): CheckContext {
  return {
    document: blankDocument(),
    model: MODEL,
    result: RESULT,
    metric: (id) =>
      id === STOREY_DRIFT_RATIO_METRIC_ID ? metrics : [],
  }
}

function valueOf(targetId: number, value: number, caseName?: string): MetricValue {
  return caseName === undefined
    ? { kind: 'value', target: { kind: 'group', id: targetId }, value }
    : { kind: 'value', target: { kind: 'group', id: targetId }, caseName, value }
}

function skipOf(targetId: number, reason: string, caseName?: string): MetricSkip {
  return caseName === undefined
    ? { kind: 'skipped', target: { kind: 'group', id: targetId }, reason }
    : { kind: 'skipped', target: { kind: 'group', id: targetId }, caseName, reason }
}

/** 跑唯一那条规格；`runChecks` 的契约校验同时生效。 */
function checkAll(metrics: readonly MetricResult[]) {
  return runChecks([storeyDriftRatioLimitCheck], contextWith(metrics))
}

/* ─────────────────────────── 三态 ─────────────────────────── */

test('位移角 1/600 ≤ 1/550：判通过，并带上作用/抗力、单位与输入快照', () => {
  const [result] = checkAll([valueOf(3, 1 / 600, '风载')])

  assert.ok(result)
  assert.equal(result.verdict, 'pass')
  assert.equal(result.demand, 1 / 600)
  assert.equal(result.capacity, 1 / 550)
  assert.equal(result.unit, 'rad')
  assert.deepEqual(result.target, { kind: 'group', id: 3 })
  assert.equal(result.caseName, '风载')
  assert.equal(result.checkId, FRAME_DRIFT_RATIO_CHECK_ID)
  assert.equal(result.codeVersion, GB50011_CODE_VERSION)

  // 计算书要能复现：限值、口径、条文出处都要在 inputs 里。
  assert.equal(result.inputs['limit'], 1 / 550)
  assert.equal(result.inputs['limitDenominator'], 550)
  assert.equal(result.inputs['metricId'], 'storey.drift-ratio')
  assert.equal(result.inputs['structureSystem'], 'frame')
  assert.equal(result.inputs['provision'], GB50011_PROVISION)
})

test('位移角 1/500 > 1/550：判不通过（不是"无法判断"）', () => {
  const [result] = checkAll([valueOf(3, 1 / 500, '地震')])

  assert.equal(result?.verdict, 'fail')
  assert.equal(result?.demand, 1 / 500)
  assert.equal(result?.capacity, FRAME_DRIFT_RATIO_LIMIT)
  assert.ok((result?.demand ?? 0) > (result?.capacity ?? 0), '不通过的依据是作用大于抗力')
})

test('判据是「≤」：恰好 1/550 判通过，1/549 判不通过', () => {
  const [onLimit] = checkAll([valueOf(1, FRAME_DRIFT_RATIO_LIMIT, '风载')])
  assert.equal(onLimit?.verdict, 'pass', '刚好卡在限值上应算满足（条文写的是"不应超过"）')
  assert.equal(onLimit?.demand, onLimit?.capacity)

  const [overLimit] = checkAll([valueOf(1, 1 / 549, '风载')])
  assert.equal(overLimit?.verdict, 'fail')

  const [safe] = checkAll([valueOf(1, 1 / 551, '风载')])
  assert.equal(safe?.verdict, 'pass')
})

test('MetricSkip → skipped，原因带上指标给的理由，且不带 demand', () => {
  const [result] = checkAll([skipOf(4, '层顶标高 4 m 附近没有结点', '风载')])

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /层间位移角指标没有给出值/)
  assert.match(result?.skipReason ?? '', /层顶标高 4 m 附近没有结点/, '指标原因必须原样带出')
  assert.deepEqual(result?.target, { kind: 'group', id: 4 })
  assert.equal(result?.caseName, '风载')
  assert.equal('demand' in (result ?? {}), false, '跳过的判据没有作用值，不能假装算了')
})

test('没有任何指标 → 一条整体 skipped，说明缺哪个插件', () => {
  const results = checkAll([])

  assert.equal(results.length, 1, '不许什么都不给：那会让"没算"在界面上消失')
  const [only] = results
  assert.equal(only?.verdict, 'skipped')
  assert.match(only?.skipReason ?? '', /storey\.drift-ratio/)
  assert.match(only?.skipReason ?? '', /bio-plugin-struct-multistory/, '必须说清装哪个插件')
  assert.match(only?.skipReason ?? '', /重新 run\(\)/, '必须说清补完数据后的下一步')
  assert.equal('target' in (only ?? {}), false, '整体跳过没有可指的实体')
  assert.equal(only?.criterion, FRAME_DRIFT_RATIO_CRITERION)
})

/* ─────────────────────── 逐层 × 逐工况 ─────────────────────── */

test('每层、每工况各一条；target 是实体、caseName 是观测条件', () => {
  const results = checkAll([
    valueOf(1, 1 / 600, '风载'),
    valueOf(1, 1 / 500, '地震'),
    valueOf(2, 1 / 900, '风载'),
    valueOf(2, 1 / 700, '地震'),
  ])

  assert.deepEqual(
    results.map((result) => [result.target?.id, result.caseName, result.verdict]),
    [
      [1, '风载', 'pass'],
      [1, '地震', 'fail'],
      [2, '风载', 'pass'],
      [2, '地震', 'pass'],
    ],
    '同一层在不同工况下是同一个实体的两个观测值，不能被拆成两个楼层',
  )
  assert.ok(results.every((result) => result.checkId === FRAME_DRIFT_RATIO_CHECK_ID))
})

test('与工况无关的指标结果不写 caseName 键（不是填空串）', () => {
  const [result] = checkAll([valueOf(1, 1 / 600)])

  assert.equal(result?.caseName, undefined)
  assert.equal('caseName' in (result ?? {}), false)
})

/* ─────────────────── 指标实现坏掉时不能冒充判定 ─────────────────── */

test('指标值是 NaN 时给 skipped，而不是让 NaN 比较成"不通过"', () => {
  const [result] = checkAll([valueOf(1, Number.NaN, '风载')])

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /非有限数值/)
  assert.equal('demand' in (result ?? {}), false)
})

test('指标值是 Infinity 时同样 skipped', () => {
  const [result] = checkAll([valueOf(1, Number.POSITIVE_INFINITY, '风载')])

  assert.equal(result?.verdict, 'skipped')
  assert.match(result?.skipReason ?? '', /Infinity/)
})

/* ─────────────────────────── 规格元数据 ─────────────────────────── */

test('规格元数据：条文号、规范标识、版本与指标需求都是数据', () => {
  assert.equal(storeyDriftRatioLimitCheck.id, 'gb50011-2010.5.5.1')
  assert.equal(storeyDriftRatioLimitCheck.label, '多高层层间位移角限值')
  assert.equal(storeyDriftRatioLimitCheck.code, GB50011_CODE)
  assert.equal(storeyDriftRatioLimitCheck.codeVersion, GB50011_CODE_VERSION)
  assert.deepEqual(storeyDriftRatioLimitCheck.requiresMetrics, ['storey.drift-ratio'])

  // 判据文字必须自己说清限值，界面不会展开 JSDoc。
  assert.match(FRAME_DRIFT_RATIO_CRITERION, /1\/550/)
  assert.match(FRAME_DRIFT_RATIO_CRITERION, /≤/)
  assert.equal(FRAME_DRIFT_RATIO_LIMIT * FRAME_DRIFT_RATIO_LIMIT_DENOMINATOR, 1)
})

test('全部指标都算不出时，逐条给 skipped（不合并成一条，也不省略）', () => {
  const results = checkAll([
    skipOf(1, '楼层 attributes 非法', '风载'),
    skipOf(1, '楼层 attributes 非法', '地震'),
  ])

  assert.equal(results.length, 2)
  assert.ok(results.every((result) => result.verdict === 'skipped'))
  assert.deepEqual(
    results.map((result) => result.caseName),
    ['风载', '地震'],
  )
})
