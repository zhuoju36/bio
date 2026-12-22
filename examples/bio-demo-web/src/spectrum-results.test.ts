import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  CaseResult,
  EnvelopeCaseResult,
  SolveResult,
  SpectrumAmplitude,
  SpectrumOutcome,
} from '@building-in-one/bio-struct-analysis'

import { serializeSolveResult } from './serialized-result.ts'
import type { SerializedEnvelopeCaseResult } from './serialized-result.ts'
import {
  SPECTRUM_AMPLITUDE_MAX_SCALARS,
  serializeSpectrumOutcome,
} from './spectrum-results.ts'

function endForces(values: readonly number[]): NonNullable<SpectrumAmplitude['endForces']> {
  return {
    values: Float64Array.from(values),
    offsets: Uint32Array.from([0, values.length]),
    elementIds: Uint32Array.from([7]),
    bases: ['local'],
    types: ['frame3d'],
  }
}

function spectrumOutcome(
  overrides: Partial<SpectrumOutcome> = {},
): SpectrumOutcome {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [
      {
        dir: 0,
        factor: 1,
        modesUsed: 1,
        massRatio: 1,
        spectrumMax: 2,
        modalResponses: [0.5],
        combinedScalar: 0.5,
        combos: Float64Array.from([0.5, 0]),
        maxDisplacement: 0.5,
        amplitude: { omissions: [] },
      },
    ],
    combined: Float64Array.from([0.5, 0]),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
    amplitude: { omissions: [] },
    ...overrides,
  }
}

function solveResult(overrides: Partial<SolveResult> = {}): SolveResult {
  return {
    cases: {},
    combinations: {},
    statuses: {},
    problems: {},
    provenance: {
      solverId: 'test',
      solverVersion: '1.0.0',
      inputHash: 'hash',
      elementTypes: ['frame3d'],
      timestamp: '2026-01-01T00:00:00.000Z',
    },
    ...overrides,
  }
}

test('serializeSolveResult：RSA 用 response-spectrum 包装变体，字段名与 amplitude 原样保留', () => {
  const outcome = spectrumOutcome({
    byDirection: [
      {
        dir: 0,
        factor: 1,
        modesUsed: 1,
        massRatio: 0.95,
        spectrumMax: 2,
        modalResponses: [0.5],
        combinedScalar: 0.5,
        combos: Float64Array.from([0.5, 0]),
        maxDisplacement: 0.5,
        amplitude: {
          endForces: endForces([1, 2]),
          reactions: Float64Array.from([3, 4]),
          reactionDofs: Uint32Array.from([0]),
          omittedReactionDofs: Uint32Array.from([1]),
          omissions: [{ quantity: 'reactions', reason: '部分自由度未纳入' }],
        },
      },
    ],
    combined: Float64Array.from([1, 2]),
    amplitude: {
      endForces: endForces([5, 6]),
      reactions: Float64Array.from([7, 8]),
      reactionDofs: Uint32Array.from([0, 1]),
      omissions: [],
    },
    warnings: ['示例警告'],
  })
  const result = solveResult({
    cases: { 反应谱: { kind: 'response-spectrum', responseSpectrum: outcome } },
    statuses: { 反应谱: 'finished' },
  })
  const serialized = serializeSolveResult(result)
  const entry = serialized.cases['反应谱']
  assert.ok(entry !== undefined)
  assert.equal(entry.kind, 'response-spectrum')
  if (entry.kind !== 'response-spectrum') throw new Error('unreachable')
  const responseSpectrum = entry.responseSpectrum
  assert.equal(responseSpectrum.method, 'SRSS')
  assert.equal(responseSpectrum.dampingRatio, 0.05)
  assert.equal(responseSpectrum.modesUsed, 1)
  assert.deepEqual([...responseSpectrum.massRatioByDir], [1, 0, 0])
  assert.equal(responseSpectrum.targetMassRatio, 0.9)
  assert.deepEqual(responseSpectrum.periodRange, { min: 1, max: 1 })
  assert.deepEqual([...responseSpectrum.combined], [1, 2])
  assert.deepEqual(responseSpectrum.directionalFactors, [{ dir: 0, factor: 1 }])
  assert.deepEqual([...responseSpectrum.warnings], ['示例警告'])
  const topEndForces = responseSpectrum.amplitude.endForces
  assert.ok(topEndForces)
  assert.deepEqual([...topEndForces.values], [5, 6])
  assert.deepEqual([...topEndForces.offsets], [0, 2])
  assert.deepEqual([...topEndForces.elementIds], [7])
  assert.deepEqual(topEndForces.bases, ['local'])
  assert.deepEqual(topEndForces.types, ['frame3d'])
  const topReactions = responseSpectrum.amplitude.reactions
  assert.ok(topReactions)
  assert.deepEqual([...topReactions], [7, 8])
  const topReactionDofs = responseSpectrum.amplitude.reactionDofs
  assert.ok(topReactionDofs)
  assert.deepEqual([...topReactionDofs], [0, 1])
  assert.equal(responseSpectrum.amplitude.omittedReactionDofs, undefined)
  assert.deepEqual(responseSpectrum.amplitude.omissions, [])
  const direction = responseSpectrum.byDirection[0]
  assert.ok(direction)
  assert.equal(direction.dir, 0)
  assert.equal(direction.factor, 1)
  assert.equal(direction.massRatio, 0.95)
  assert.equal(direction.spectrumMax, 2)
  assert.deepEqual([...direction.modalResponses], [0.5])
  assert.equal(direction.combinedScalar, 0.5)
  assert.deepEqual([...direction.combos], [0.5, 0])
  assert.equal(direction.maxDisplacement, 0.5)
  const directionEndForces = direction.amplitude.endForces
  assert.ok(directionEndForces)
  assert.deepEqual([...directionEndForces.values], [1, 2])
  const directionReactionDofs = direction.amplitude.reactionDofs
  assert.ok(directionReactionDofs)
  assert.deepEqual([...directionReactionDofs], [0])
  const directionOmittedDofs = direction.amplitude.omittedReactionDofs
  assert.ok(directionOmittedDofs)
  assert.deepEqual([...directionOmittedDofs], [1])
  assert.deepEqual(direction.amplitude.omissions, [
    { quantity: 'reactions', reason: '部分自由度未纳入' },
  ])
  // JSON 安全：类型数组已全部转为普通数组。
  const json = JSON.parse(JSON.stringify(responseSpectrum)) as { amplitude: { endForces: { values: number[] } } }
  assert.deepEqual(json.amplitude.endForces.values, [5, 6])
})

test('serializeSpectrumOutcome：旧 RSA 结果缺 amplitude 时给需重算 omissions，不补零', () => {
  const legacy = {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 1,
    massRatioByDir: [1, 0, 0],
    targetMassRatio: 0.9,
    periodRange: { min: 1, max: 1 },
    byDirection: [
      {
        dir: 0,
        factor: 1,
        modesUsed: 1,
        massRatio: 1,
        spectrumMax: 2,
        modalResponses: [0.5],
        combinedScalar: 0.5,
        combos: Float64Array.from([0.5, 0]),
        maxDisplacement: 0.5,
      },
    ],
    combined: Float64Array.from([1, 2]),
    directionalFactors: [{ dir: 0, factor: 1 }],
    warnings: [],
  } as unknown as SpectrumOutcome
  const serialized = serializeSpectrumOutcome(legacy)
  assert.ok(serialized.amplitude)
  assert.equal(serialized.amplitude.endForces, undefined)
  assert.equal(serialized.amplitude.reactions, undefined)
  assert.ok(serialized.amplitude.omissions.every((item) => /重新求解/.test(item.reason)))
  assert.ok(serialized.amplitude.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(serialized.amplitude.omissions.some((item) => item.quantity === 'reactions'))
  assert.ok(
    serialized.byDirection[0]?.amplitude.omissions.some((item) => /重新求解/.test(item.reason)),
  )
  assert.deepEqual([...serialized.combined], [1, 2], '位移幅值仍保留')
  assert.equal(serialized.amplitude.endForces === undefined, true)

  const wrapped = serializeSolveResult(
    solveResult({
      cases: { 反应谱: { kind: 'response-spectrum', responseSpectrum: legacy } },
      statuses: { 反应谱: 'finished' },
    }),
  )
  const entry = wrapped.cases['反应谱']
  assert.ok(entry !== undefined)
  assert.equal(entry.kind, 'response-spectrum')
  if (entry.kind !== 'response-spectrum') throw new Error('unreachable')
  assert.ok(entry.responseSpectrum.amplitude.omissions.some((item) => /重新求解/.test(item.reason)))
})

test('serializeSpectrumOutcome：amplitude 存在但缺量与 omissions 时仍显式补原因', () => {
  const serialized = serializeSpectrumOutcome(spectrumOutcome())
  assert.equal(serialized.amplitude.endForces, undefined)
  assert.equal(serialized.amplitude.reactions, undefined)
  assert.ok(serialized.amplitude.omissions.some((item) => item.quantity === 'end-forces'))
  assert.ok(serialized.amplitude.omissions.some((item) => item.quantity === 'reactions'))
  assert.ok(
    serialized.byDirection[0]?.amplitude.omissions.some((item) => item.quantity === 'end-forces'),
  )
})

test('serializeSpectrumOutcome：端力幅值超 2e6 标量时整量省略，保留位移/元数据与反力', () => {
  const hugeValues = new Float64Array(SPECTRUM_AMPLITUDE_MAX_SCALARS + 1)
  const outcome = spectrumOutcome({
    byDirection: [],
    amplitude: {
      endForces: {
        values: hugeValues,
        offsets: Uint32Array.from([0, hugeValues.length]),
        elementIds: Uint32Array.from([7]),
        bases: ['local'],
        types: ['frame3d'],
      },
      reactions: Float64Array.from([1, 2]),
      omissions: [],
    },
  })
  const serialized = serializeSpectrumOutcome(outcome)
  assert.equal(serialized.amplitude.endForces, undefined)
  const serializedReactions = serialized.amplitude.reactions
  assert.ok(serializedReactions)
  assert.deepEqual([...serializedReactions], [1, 2], '反力未超限应保留')
  assert.ok(
    serialized.amplitude.omissions.some(
      (item) => item.quantity === 'end-forces' && item.reason.includes('2000000'),
    ),
  )
  assert.deepEqual([...serialized.combined], [0.5, 0], '位移幅值仍保留')
  assert.equal(serialized.method, 'SRSS')
})

test('serializeSpectrumOutcome：反力幅值超 2e6 标量时整量省略，保留位移/元数据与端力', () => {
  const hugeReactions = new Float64Array(SPECTRUM_AMPLITUDE_MAX_SCALARS + 1)
  const outcome = spectrumOutcome({
    byDirection: [],
    amplitude: {
      endForces: endForces([1, 2]),
      reactions: hugeReactions,
      reactionDofs: Uint32Array.from([0, 1]),
      omittedReactionDofs: Uint32Array.from([2]),
      omissions: [],
    },
  })
  const serialized = serializeSpectrumOutcome(outcome)
  assert.equal(serialized.amplitude.reactions, undefined)
  assert.equal(
    serialized.amplitude.reactionDofs,
    undefined,
    '反力整量省略时不能再下发只覆盖它的 DOF 清单',
  )
  assert.equal(serialized.amplitude.omittedReactionDofs, undefined)
  assert.ok(serialized.amplitude.endForces, '端力未超限应保留')
  assert.ok(
    serialized.amplitude.omissions.some(
      (item) => item.quantity === 'reactions' && item.reason.includes('2000000'),
    ),
  )
  assert.deepEqual([...serialized.combined], [0.5, 0])
})

test('serializeSolveResult：envelope 组合保留 kind/min/max/governing/sources/omissions', () => {
  const branch = (values: readonly number[]): CaseResult => ({
    displacements: Float64Array.from(values),
    reactions: Float64Array.from([1, 2]),
    localEndForces: endForces([3, 4]),
  })
  const envelope: EnvelopeCaseResult = {
    kind: 'envelope',
    min: branch([-1, -2]),
    max: branch([3, 4]),
    governing: branch([3, -2]),
    sources: [
      { name: '恒载', factor: 1.2, kind: 'static' },
      { name: '反应谱', factor: 0.5, kind: 'response-spectrum' },
    ],
    omissions: [{ quantity: 'reactions', reason: '反力覆盖不完整', source: '反应谱' }],
  }
  const serialized = serializeSolveResult(solveResult({ combinations: { 基本组合: envelope } }))
  const combination = serialized.combinations['基本组合']
  if (
    combination === undefined ||
    (combination as { readonly kind?: unknown }).kind !== 'envelope'
  ) {
    throw new Error('组合包络应保留 kind=envelope')
  }
  const envelopeSerialized = combination as SerializedEnvelopeCaseResult
  assert.deepEqual([...envelopeSerialized.min.displacements!], [-1, -2])
  assert.deepEqual([...envelopeSerialized.max.displacements!], [3, 4])
  assert.deepEqual([...envelopeSerialized.governing.displacements!], [3, -2])
  assert.equal('kind' in envelopeSerialized.min, false, 'min 是平铺 SerializedCaseResult')
  assert.ok(envelopeSerialized.min.localEndForces)
  assert.deepEqual(envelopeSerialized.sources, [
    { name: '恒载', factor: 1.2, kind: 'static' },
    { name: '反应谱', factor: 0.5, kind: 'response-spectrum' },
  ])
  assert.deepEqual(envelopeSerialized.omissions, [
    { quantity: 'reactions', reason: '反力覆盖不完整', source: '反应谱' },
  ])
})
