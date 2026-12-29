/**
 * P164：sidecar 线协议的**编解码 / 严格校验**测试。
 *
 * 这里不启动子进程（那是 `solve-sidecar-runner.test.ts` 的事），只钉住三件事：
 *
 *  1. 请求编码 → 解析后字段不丢，且畸形请求报可操作错误、不抛 TypeError；
 *  2. `AnalysisRun` 里的 TypedArray / `NaN` / `±Infinity` / `-0` 经 JSON 往返仍
 *     保持具体类型与数值（这是 sidecar 与 worker 结果逐位一致的前提）；
 *  3. 畸形响应行 / 未知消息 / 超长行 / 未知标记都变成可读错误，而不是半截对象。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isEnvelopeCaseResult } from '@building-in-one/bio-struct-analysis'

import { buildWorkspace } from './model.ts'
import {
  SOLVE_SIDECAR_MAX_LINE_CHARS,
  SOLVE_SIDECAR_REQUEST_TYPE,
  assertSolveSidecarLineSize,
  encodeSolveMessage,
  encodeSolveSidecarRequest,
  parseSolveMessage,
  parseSolveSidecarLine,
  parseSolveSidecarRequest,
  parseSolveSidecarRequestLine,
} from './solve-sidecar-protocol.ts'
import { sampleRun } from './struct-wiring-test-helpers.ts'

/** 一个合法的请求记录（字段与 `SolveWorkerInput` 对齐）。 */
function requestRecord() {
  return {
    type: SOLVE_SIDECAR_REQUEST_TYPE,
    id: 'solve-test-1',
    document: buildWorkspace('portal-frame').document,
    workspaceId: 'portal-frame',
    femrsModule: '/tmp/femrs-test.js',
    specializationIds: ['multistory'],
  }
}

test('请求：编码 → 解析后文档 / 工况 / 特化原样保留', () => {
  const record = requestRecord()
  const parsed = parseSolveSidecarRequestLine(encodeSolveSidecarRequest(record, record.id))
  assert.equal(parsed.type, SOLVE_SIDECAR_REQUEST_TYPE)
  assert.equal(parsed.id, 'solve-test-1')
  assert.equal(parsed.workspaceId, 'portal-frame')
  assert.equal(parsed.femrsModule, '/tmp/femrs-test.js')
  assert.deepEqual(parsed.specializationIds, ['multistory'])
  assert.deepEqual(parsed.document, record.document)
  assert.equal(parsed.caseName, undefined)
})

test('ADR-0080：仅提供原生 femrsSidecarBin（无可选 femrsModule）时请求合法且往返保真', () => {
  const base = requestRecord()
  const nativeOnly = {
    document: base.document,
    workspaceId: base.workspaceId,
    femrsSidecarBin: '/opt/femrs/bin/femrs',
    specializationIds: base.specializationIds,
  }
  const parsed = parseSolveSidecarRequestLine(encodeSolveSidecarRequest(nativeOnly, 'solve-native-only'))
  assert.equal(parsed.femrsModule, undefined)
  assert.equal(parsed.femrsSidecarBin, '/opt/femrs/bin/femrs')
})

test('请求：caseName 可选，非法空串显式拒绝', () => {
  const record = requestRecord()
  const parsed = parseSolveSidecarRequest({ ...record, caseName: '恒载' })
  assert.equal(parsed.caseName, '恒载')
  assert.throws(
    () => parseSolveSidecarRequest({ ...record, caseName: '' }),
    /caseName 必须是非空字符串或省略/,
  )
})

test('请求：caseNames 批量往返保真；与 caseName 冲突显式拒绝', () => {
  const record = requestRecord()
  const parsed = parseSolveSidecarRequestLine(
    encodeSolveSidecarRequest({ ...record, caseNames: ['恒载', '风载'] }, record.id),
  )
  assert.deepEqual(parsed.caseNames, ['恒载', '风载'])
  assert.throws(
    () =>
      parseSolveSidecarRequest({
        ...record,
        caseName: '恒载',
        caseNames: ['风载'],
      }),
    /不能同时收到 caseName 和 caseNames/,
  )
})

test('请求：畸形输入报可操作错误（不是 TypeError）', () => {
  const record = requestRecord()
  const cases: readonly (readonly [string, unknown, RegExp])[] = [
    ['null', null, /必须是 JSON 对象/],
    ['数组', [], /必须是 JSON 对象/],
    ['type 错', { ...record, type: 'solve' }, /type 必须是/],
    ['缺 id', { ...record, id: undefined }, /缺少 id/],
    ['空 id', { ...record, id: '' }, /缺少 id/],
    ['缺文档', { ...record, document: null }, /没有收到文档/],
    ['缺工作区', { ...record, workspaceId: '' }, /workspaceId/],
    ['缺内核', { ...record, femrsModule: undefined }, /femrsModule/],
    ['特化非数组', { ...record, specializationIds: 'multistory' }, /specializationIds/],
    ['特化含非字符串', { ...record, specializationIds: [1] }, /specializationIds/],
  ]
  for (const [label, value, pattern] of cases) {
    assert.throws(
      () => parseSolveSidecarRequest(value),
      (error: unknown) => {
        assert.ok(error instanceof Error, `${label} 必须抛 Error`)
        assert.ok(error.message.length > 0, `${label} 必须有可读消息`)
        assert.match(error.message, pattern, `${label} 的消息应可定位`)
        return true
      },
      label,
    )
  }
  // 非 JSON 行：消息里要带原文片段，方便定位是哪个依赖把日志写到了 stdout。
  assert.throws(
    () => parseSolveSidecarRequestLine('not-json'),
    /不是合法 JSON.*not-json/s,
  )
  assert.throws(() => parseSolveSidecarRequestLine('   '), /空行/)
})

test('结果：TypedArray / NaN / ±Infinity / -0 经 NDJSON 往返保持类型与数值', () => {
  const base = sampleRun()
  const run = sampleRun({
    result: {
      ...base.result,
      combinations: {
        组合: {
          displacements: Float64Array.from([-0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5]),
          localEndForces: {
            values: Float64Array.from([1.25, -2.5, 3.75, 0]),
            offsets: Uint32Array.from([0, 4]),
            elementIds: Uint32Array.from([9]),
            bases: ['local'],
            types: ['frame3d'],
          },
        },
      },
    },
  })

  const line = encodeSolveMessage({ type: 'result', run }).trimEnd()
  const parsed = parseSolveSidecarLine(line)
  assert.equal(parsed.type, 'result')
  if (parsed.type !== 'result') return

  // inputHash / solverId 等普通字段原样回来。
  assert.equal(parsed.run.inputHash, run.inputHash)
  assert.equal(parsed.run.result.provenance.inputHash, run.result.provenance.inputHash)

  const staticCase = parsed.run.result.cases['恒载']
  assert.equal(staticCase?.kind, 'static')
  if (staticCase?.kind !== 'static') return
  const originalCase = run.result.cases['恒载']
  assert.equal(originalCase?.kind, 'static')
  if (originalCase?.kind !== 'static') return
  assert.ok(staticCase.result.displacements instanceof Float64Array, '位移必须还原成 Float64Array')
  assert.deepEqual(staticCase.result.displacements, originalCase.result.displacements)

  const comboRaw = parsed.run.result.combinations['组合']
  if (comboRaw === undefined || isEnvelopeCaseResult(comboRaw)) {
    throw new Error('普通静力组合应是 CaseResult')
  }
  const combo = comboRaw
  assert.ok(combo?.displacements instanceof Float64Array, '组合位移必须还原成 Float64Array')
  const values = combo.displacements
  assert.ok(Object.is(values[0], -0), '-0 不能变成 0')
  assert.ok(Number.isNaN(values[1]), 'NaN 不能变成 null')
  assert.equal(values[2], Number.POSITIVE_INFINITY)
  assert.equal(values[3], Number.NEGATIVE_INFINITY)
  assert.equal(values[4], 1.5)

  const table = combo.localEndForces
  assert.ok(table !== undefined)
  assert.ok(table.values instanceof Float64Array, '端力 values 必须是 Float64Array')
  assert.ok(table.offsets instanceof Uint32Array, '端力 offsets 必须是 Uint32Array（不是普通对象）')
  assert.ok(table.elementIds instanceof Uint32Array)
  assert.deepEqual(Array.from(table.offsets), [0, 4])
  assert.deepEqual(Array.from(table.elementIds), [9])
})

test('响应：ready / log / error 的结构校验', () => {
  assert.deepEqual(parseSolveMessage({ type: 'ready', loadMs: 12.5 }), {
    type: 'ready',
    loadMs: 12.5,
  })
  assert.deepEqual(
    parseSolveMessage({
      type: 'log',
      entry: { at: '2026-01-01T00:00:00.000Z', level: 'warn', scope: 'run', message: '慢' },
    }),
    {
      type: 'log',
      entry: { at: '2026-01-01T00:00:00.000Z', level: 'warn', scope: 'run', message: '慢' },
    },
  )
  assert.deepEqual(parseSolveMessage({ type: 'error', code: 'solve-failed', message: '算不了' }), {
    type: 'error',
    code: 'solve-failed',
    message: '算不了',
  })

  const bad: readonly unknown[] = [
    null,
    {},
    { type: 'ready' },
    { type: 'ready', loadMs: -1 },
    { type: 'ready', loadMs: Number.NaN },
    { type: 'log' },
    { type: 'log', entry: { at: '', level: 'info', scope: 'run', message: 'x' } },
    { type: 'log', entry: { at: 't', level: 'debug', scope: 'run', message: 'x' } },
    { type: 'log', entry: { at: 't', level: 'info', scope: '', message: 'x' } },
    { type: 'result', run: null },
    { type: 'result', run: {} },
    {
      type: 'result',
      run: {
        solverId: 's',
        inputHash: 'h',
        dofs: 0,
        derivedFingerprint: 'f',
        elapsedMs: 1,
        ranAt: 't',
        result: {},
      },
    },
    { type: 'error', code: '', message: 'x' },
    { type: 'error', code: 'solve-failed', message: '' },
    { type: 'unknown' },
  ]
  for (const value of bad) {
    assert.throws(
      () => parseSolveMessage(value),
      (error: unknown) => error instanceof Error && error.message.length > 0,
      JSON.stringify(value),
    )
  }
})

test('响应：native-status 与 ready.native 同形校验（含 pid=null）', () => {
  const native = {
    configured: true,
    binaryPath: '/fake/femrs',
    ready: true,
    pid: 123,
    protocolVersion: 2,
    kernelVersion: 'fake',
    sessionId: 's-123',
    capabilities: {
      analysis: ['linear'],
      elements: ['frame3d'],
      features: [],
    },
    error: null,
    errorCode: null,
  }
  assert.deepEqual(parseSolveMessage({ type: 'native-status', native }), {
    type: 'native-status',
    native,
  })
  const dead = { ...native, ready: false, pid: null, sessionId: null }
  assert.deepEqual(parseSolveMessage({ type: 'native-status', native: dead }), {
    type: 'native-status',
    native: dead,
  })
  assert.deepEqual(parseSolveMessage({ type: 'ready', loadMs: 1, native }), {
    type: 'ready',
    loadMs: 1,
    native,
  })
  assert.throws(
    () => parseSolveMessage({ type: 'native-status' }),
    /native-status\.native/,
  )
  assert.throws(
    () => parseSolveMessage({ type: 'native-status', native: { ...native, pid: 0 } }),
    /native-status\.native\.pid/,
  )
})

test('响应行：非 JSON / 未知标记 / 未知数组类型 / 超长行都报协议错误', () => {
  assert.throws(() => parseSolveSidecarLine('{'), /不是合法 NDJSON/)
  assert.throws(() => parseSolveSidecarLine('   '), /空行/)
  assert.throws(
    () => parseSolveSidecarLine('{"type":"result","run":{"$bioTypedArray":"BigInt64Array","values":[]}}'),
    /未知的类型化数组标记.*BigInt64Array/,
  )
  assert.throws(
    () => parseSolveSidecarLine('{"type":"result","run":{"$bioTypedArray":"Float64Array","values":["x"]}}'),
    /缺少数值数组/,
  )
  assert.throws(
    () => parseSolveSidecarLine('{"$bioNumber":"wat"}'),
    /不认识的特殊数值标记/,
  )
  // 大小上限：用一个很小的 maxChars 覆盖同一段判定，避免测试真的分配 64 MB。
  assert.doesNotThrow(() => assertSolveSidecarLineSize('{}', 2))
  assert.throws(() => assertSolveSidecarLineSize('{} ', 2), /单行超过 2 字符上限/)
  assert.ok(SOLVE_SIDECAR_MAX_LINE_CHARS > 8_800_000, '默认上限必须能容纳网架级别结果')
})

test('结果：非法 AnalysisRun 骨架不会进入下游（缺 inputHash / cases）', () => {
  const run = sampleRun() as unknown as Record<string, unknown>
  const result = run['result'] as Record<string, unknown>
  assert.throws(
    () => parseSolveMessage({ type: 'result', run: { ...run, inputHash: '' } }),
    /run\.inputHash/,
  )
  assert.throws(
    () => parseSolveMessage({ type: 'result', run: { ...run, result: { ...result, cases: null } } }),
    /run\.result\.cases/,
  )
})


test('特化描述符（ADR-0085）：纯数据 specializations 经 sidecar 协议往返保真', () => {
  const descriptor = {
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: {
          elevation: { type: 'number' as const, required: true, description: '层底标高（米）' },
          height: { type: 'number' as const, required: true, description: '层高（米）' },
        },
      },
    ],
  }
  const record = { ...requestRecord(), specializations: [descriptor] }
  const parsed = parseSolveSidecarRequestLine(encodeSolveSidecarRequest(record, record.id))
  assert.deepEqual(parsed.specializations, [descriptor])
  // 畸形描述符必须被校验器拒绝（而不是在 worker 构造注册表时崩）。
  assert.throws(
    () =>
      parseSolveSidecarRequest({
        ...record,
        specializations: [{ id: 'bad', label: '坏特化', groupKinds: 'not-array' }],
      }),
    /groupKinds 必须是数组/,
  )
  // attributes 的内层 ValueSpec 也必须在协议边界校验：null / 未知 type /
  // 坏 properties 不能穿到 worker 的 validateValue 才崩。
  for (const [badAttributes, pattern] of [
    [{ elevation: null }, /attributes\.elevation 不是合法的 ValueSpec/],
    [{ elevation: { type: 'bogus' } }, /attributes\.elevation\.type/],
    [{ elevation: { type: 'object', properties: null } }, /properties 必须是对象/],
    [
      { elevation: { type: 'number', enum: ['not-number'] } },
      /attributes\.elevation\.enum 必须是有限数值数组/,
    ],
    [
      { elevation: { type: 'array', items: null } },
      /attributes\.elevation\.items 不是合法的 ValueSpec/,
    ],
  ] as const) {
    assert.throws(
      () =>
        parseSolveSidecarRequest({
          ...record,
          specializations: [
            {
              ...descriptor,
              groupKinds: [{ ...descriptor.groupKinds[0], attributes: badAttributes }],
            },
          ],
        }),
      pattern,
      `畸形 attributes ${JSON.stringify(badAttributes)} 应在协议边界报可读错误`,
    )
  }
})
