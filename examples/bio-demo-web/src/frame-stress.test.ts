/**
 * 「框架应力」数据层测试（`node --test`）。
 *
 * 覆盖请求状态机（200 / 400 / 409 / 422 / 503）与**构件聚合**的决策点：
 *  - `i/j` 取第一个单元的 i 端 / 最后一个单元的 j 端（变截面构件不能按结点猜）；
 *  - `peak` 轴向按绝对值保留符号、剪/vm 取最大；
 *  - `skipped` 不当 0；没有框架构件时 `members: []` 而不是报错；
 *  - 工况/组合两条查找路径、非静力结果显式 422。
 *
 * 夹具是**小模型**（两根 frame3d 单元）而不是整份三层框架：这里测的是聚合与
 * HTTP 帧，不是求解；力学公式由 `bio-struct-analysis` 的 `stress.test.ts` 钉住。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel, CaseResult, SolveResult } from '@building-in-one/bio-struct-analysis'
import type { AnalysisRun } from '@building-in-one/bio-plugin-struct-workbench'

import { FRAME_STRESS_ENDPOINT, frameStressReport, frameStressRequest } from './frame-stress.ts'
import type { FrameStressService, FrameStressSuccessBody } from './frame-stress.ts'

/* ─────────────────────────── 夹具 ─────────────────────────── */

const AREA = 0.3 * 0.6
const IW = (0.3 * 0.6 ** 3) / 12
const IV = (0.6 * 0.3 ** 3) / 12
const ASV = (5 / 6) * AREA
const ASW = (5 / 6) * AREA
const PROPS: Readonly<Record<string, unknown>> = {
  A: AREA,
  Iv: IV,
  Iw: IW,
  Wv: IV / 0.15,
  Ww: IW / 0.3,
  Asv: ASV,
  Asw: ASW,
  bDir: [0, -1, 0],
  hDir: [0, 0, 1],
  principalAngle: 0,
}

/** 一根 6 m 梁切成两个 frame3d 单元（结点 1-2-3）。 */
function modelOf(props: Readonly<Record<string, unknown>> = PROPS): AnalysisModel {
  return {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [3, 0, 0] },
      { id: 3, coords: [6, 0, 0] },
    ],
    elements: [
      { id: 11, type: 'frame3d', nodes: [1, 2], props },
      { id: 12, type: 'frame3d', nodes: [2, 3], props },
    ],
  }
}

/** 12 元局部端力：只设需要的下标。 */
function force12(components: Partial<Record<number, number>>): number[] {
  const values = new Array<number>(12).fill(0)
  for (const [index, value] of Object.entries(components)) values[Number(index)] = value ?? 0
  return values
}

/** 两个单元的端力 → CaseResult（CSR）。 */
function caseResultOfTuples(tuples: readonly (readonly number[])[]): CaseResult {
  const values: number[] = []
  const offsets: number[] = [0]
  for (const tuple of tuples) {
    values.push(...tuple)
    offsets.push(values.length)
  }
  return {
    localEndForces: {
      values: Float64Array.from(values),
      offsets: Uint32Array.from(offsets),
      elementIds: Uint32Array.from([11, 12]),
      bases: ['local', 'local'],
      types: ['frame3d', 'frame3d'],
    },
  }
}

function solveResult(cases: SolveResult['cases'], combinations: SolveResult['combinations'] = {}): SolveResult {
  return {
    cases,
    combinations,
    provenance: {
      solverId: 'fake',
      solverVersion: '0',
      inputHash: 'hash',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
    statuses: {},
    problems: {},
  }
}

function runOf(result: SolveResult): AnalysisRun {
  return {
    solverId: 'fake',
    inputHash: 'hash',
    dofs: 6,
    derivedFingerprint: 'fp',
    result,
    elapsedMs: 1,
    ranAt: '2026-01-01T00:00:00.000Z',
  }
}

function serviceOf(options: {
  readonly model?: AnalysisModel
  readonly memberToElements?: ReadonlyMap<number, readonly number[]>
  readonly run?: AnalysisRun | undefined
  readonly derived?: boolean
  readonly combinationResult?: (name: string) => CaseResult
} = {}): FrameStressService {
  const model = options.model ?? modelOf()
  return {
    derivedModel: () =>
      options.derived === false
        ? undefined
        : { model, memberToElements: options.memberToElements ?? new Map([[101, [11, 12]]]) },
    result: () => ('run' in options ? options.run : defaultRun),
    ...(options.combinationResult === undefined
      ? {}
      : { combinationResult: options.combinationResult }),
  }
}

/** 恒定轴力 + 两端剪力：i 端 100 kN、j 端 50 kN；可核对首尾聚合与 peak。 */
const CASE = caseResultOfTuples([
  force12({ 0: -100e3, 1: 30e3, 2: 60e3, 6: 100e3, 7: -30e3, 8: -60e3 }),
  force12({ 0: -50e3, 1: 10e3, 2: 20e3, 6: 50e3, 7: -10e3, 8: -20e3 }),
])

const defaultRun = runOf(solveResult({ 恒载: { kind: 'static', result: CASE } }))

/** 断言并收窄成功响应。 */
function expectOk(response: Awaited<ReturnType<typeof frameStressRequest>>): FrameStressSuccessBody {
  assert.equal(response.body.ok, true, JSON.stringify(response.body))
  if (response.body.ok !== true) throw new Error('不可达')
  return response.body
}

/* ─────────────────────────── 聚合 ─────────────────────────── */

test('聚合：i 取第一个单元 i 端、j 取最后一个单元 j 端、peak 取两端绝对值最大（轴向保留符号）', () => {
  const report = frameStressReport(modelOf(), new Map([[101, [11, 12]]]), CASE)
  assert.equal(report.members.length, 1)
  const member = report.members[0]!
  assert.equal(member.member, 101)
  // i 端：first element(11) 的 i 端 → N = −local[0] = 100 kN → 100e3/A。
  assert.equal(member.i.axial, 100e3 / AREA)
  // j 端：last element(12) 的 j 端 → N = +local[6] = 50 kN。
  assert.equal(member.j.axial, 50e3 / AREA)
  // peak 轴向 = 绝对值最大者 100 kN（保留正号）。
  assert.equal(member.peak.axial, 100e3 / AREA)
  // peak 剪应力取两端最大（元素 11 的 i 端 30/60 kN）。
  assert.equal(member.peak.shearV, 30e3 / ASV)
  assert.equal(member.peak.shearW, 60e3 / ASW)
  assert.equal(member.i.shearV, 30e3 / ASV)
  assert.equal(member.i.shearW, 60e3 / ASW)
  assert.equal(member.j.shearV, 10e3 / ASV)
  assert.equal(member.j.shearW, 20e3 / ASW)
  assert.ok(member.peak.vonMises >= Math.abs(member.peak.axial), 'vm 至少包含轴向项')
  // 构件顺序按 id 升序（不是 Map 插入顺序）。
  assert.deepEqual(
    frameStressReport(modelOf(), new Map([[102, [11]], [101, [12]]]), CASE).members.map((m) => m.member),
    [101, 102],
  )
})

test('聚合：压杆的 peak.axial 保留负号（按绝对值选、不取 abs）', () => {
  const compression = caseResultOfTuples([
    force12({ 0: 100e3, 6: -100e3 }),
    force12({ 0: 50e3, 6: -50e3 }),
  ])
  const report = frameStressReport(modelOf(), new Map([[101, [11, 12]]]), compression)
  assert.equal(report.members[0]!.peak.axial, -100e3 / AREA)
})

/* ─────────────────────────── 请求状态机 ─────────────────────────── */

test('请求 200：静力工况 → units=Pa、caseName 回显、notes 写明平均剪应力口径', async () => {
  const response = await frameStressRequest({ service: serviceOf(), caseName: '恒载' })
  assert.equal(response.status, 200)
  const body = expectOk(response)
  assert.equal(body.caseName, '恒载')
  assert.equal(body.units, 'Pa')
  assert.equal(body.members.length, 1)
  assert.equal(frameStressReport(modelOf(), new Map([[101, [11, 12]]]), CASE).members[0]!.i.axial, 100e3 / AREA)
  assert.ok(body.notes.some((note) => /平均剪应力|Timoshenko/.test(note)), 'notes 必须写明平均剪应力口径')
  assert.ok(body.notes.some((note) => /不含扭转/.test(note)), 'notes 必须写明不含扭转')
})

test('请求 200：组合名也能查（组合直接是 CaseResult，不走 staticResultOf）', async () => {
  const run = runOf(solveResult({ 恒载: { kind: 'static', result: CASE } }, { 组合1: CASE }))
  const response = await frameStressRequest({
    service: serviceOf({ run }),
    caseName: '组合1',
  })
  assert.equal(response.status, 200)
  assert.equal(expectOk(response).caseName, '组合1')
})

test('请求 200：同名工况优先于组合（组合是包络也不影响工况结果）', async () => {
  const run = runOf(
    solveResult(
      { 同名: { kind: 'static', result: CASE } },
      {
        同名: {
          kind: 'envelope',
          min: CASE,
          max: CASE,
          governing: CASE,
          sources: [],
          omissions: [],
        } as never,
      },
    ),
  )
  const response = await frameStressRequest({ service: serviceOf({ run }), caseName: '同名' })
  assert.equal(response.status, 200)
  assert.equal(expectOk(response).caseName, '同名')
})

test('请求 200：没有框架构件时 members=[]，skipped 与 notes 说明原因（不报 422）', async () => {
  const shellModel: AnalysisModel = {
    dofs: 6,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [{ id: 21, type: 'shell4', nodes: [1, 2], props: {} }],
  }
  const shellCase: CaseResult = {
    localEndForces: {
      values: Float64Array.from(new Array(24).fill(0)),
      offsets: Uint32Array.from([0, 24]),
      elementIds: Uint32Array.from([21]),
      bases: ['local'],
      types: ['shell4'],
    },
  }
  const run = runOf(solveResult({ 恒载: { kind: 'static', result: shellCase } }))
  const response = await frameStressRequest({
    service: serviceOf({ model: shellModel, memberToElements: new Map([[1, [21]]]), run }),
    caseName: '恒载',
  })
  assert.equal(response.status, 200)
  const body = expectOk(response)
  assert.deepEqual(body.members, [])
  assert.equal(body.skipped.length, 1)
  assert.equal(body.skipped[0]!.member, 1)
  assert.equal(body.skipped[0]!.element, 21)
  assert.ok(body.notes.some((note) => /没有可给出框架应力/.test(note)))
})

test('请求 200：结果只含工况时，组合由 combinationResult 按需合成', async () => {
  const calls: string[] = []
  const model: AnalysisModel = {
    ...modelOf(),
    cases: [{ name: '恒载', type: 'linear-static', spec: { type: 'linear-static' } }],
    combinations: [
      { name: '基本组合', kind: 'linear-add', factors: { 恒载: 1.2 } },
    ],
  }
  const run = runOf({
    ...solveResult({ 恒载: { kind: 'static', result: CASE } }),
    combinations: {},
  })
  const response = await frameStressRequest({
    service: serviceOf({
      model,
      run,
      combinationResult: (name) => {
        calls.push(name)
        return CASE
      },
    }),
    caseName: '基本组合',
  })
  assert.equal(response.status, 200)
  assert.deepEqual(calls, ['基本组合'])
  assert.equal(expectOk(response).caseName, '基本组合')
})

test('请求 503：没有结构工作台', async () => {
  const response = await frameStressRequest({ service: undefined, caseName: '恒载' })
  assert.equal(response.status, 503)
  assert.equal(response.body.ok, false)
  if (response.body.ok === false) assert.equal(response.body.error.code, 'capability-missing')
})

test('请求 409：没有可分析文档 / 没有结果（两条原因分开）', async () => {
  const noDocument = await frameStressRequest({
    service: serviceOf({ derived: false }),
    caseName: '恒载',
  })
  assert.equal(noDocument.status, 409)
  if (noDocument.body.ok === false) assert.equal(noDocument.body.error.code, 'document-missing')

  const noResult = await frameStressRequest({
    service: { derivedModel: () => ({ model: modelOf(), memberToElements: new Map() }), result: () => undefined },
    caseName: '恒载',
  })
  assert.equal(noResult.status, 409)
  if (noResult.body.ok === false) assert.equal(noResult.body.error.code, 'result-missing')
})

test('请求 422：工况不存在（消息列出可选项）', async () => {
  const response = await frameStressRequest({ service: serviceOf(), caseName: '不存在' })
  assert.equal(response.status, 422)
  if (response.body.ok === false) {
    assert.equal(response.body.error.code, 'frame-stress-case-not-found')
    assert.match(response.body.error.message, /恒载/)
  }
})

test('请求 422：模态/时程/屈曲等没有 cases 条目的结果不能当静力', async () => {
  const run = runOf(
    solveResult({
      模态: {
        kind: 'modal',
        modal: { converged: true, frequencies: [], eigenvalues: [], modes: [] },
      },
    }),
  )
  const response = await frameStressRequest({ service: serviceOf({ run }), caseName: '模态' })
  assert.equal(response.status, 422)
  if (response.body.ok === false) {
    assert.equal(response.body.error.code, 'frame-stress-case-not-static')
    assert.match(response.body.error.message, /模态/)
  }
})

test('请求 400：缺 case 参数（不是"工况不存在"）', async () => {
  const response = await frameStressRequest({ service: serviceOf(), caseName: '   ' })
  assert.equal(response.status, 400)
  if (response.body.ok === false) assert.equal(response.body.error.code, 'frame-stress-case-missing')
})

test('端点常量：客户端 store 与验收脚本共用同一个路径', () => {
  assert.equal(FRAME_STRESS_ENDPOINT, '/api/struct/frame-stress')
})
