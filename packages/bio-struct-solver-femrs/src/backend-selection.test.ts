import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'

import { deriveFemrsRequirements, selectFemrsBackend } from './backend.ts'
import type { FemrsBackend, FemrsCapabilities } from './backend.ts'

const model: AnalysisModel = {
  dofs: 3,
  nodes: [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [1, 0, 0] },
  ],
  elements: [],
  restraints: [],
  cases: [],
}

function fakeBackend(
  kind: 'native' | 'wasm',
  capabilities: FemrsCapabilities | undefined,
): FemrsBackend {
  return {
    kind,
    async ensureReady() {
      return {
        kind,
        kernelVersion: kind === 'native' ? '0.3.4-native' : '0.3.3',
        ...(capabilities === undefined ? {} : { capabilities }),
      }
    },
  } as unknown as FemrsBackend
}

function capabilitiesFrom(
  requirement: ReturnType<typeof deriveFemrsRequirements>,
  drop: readonly string[] = [],
): FemrsCapabilities {
  return {
    analysis: [...requirement.analysis],
    elements: [...requirement.elements],
    features: requirement.features.filter((feature) => !drop.includes(feature)),
  }
}

test('ADR-0076 F-08：反应谱要求 modal.mode-forces；纯模态分析不要求', () => {
  const spectrum = deriveFemrsRequirements(model, ['response-spectrum'])
  assert.ok(spectrum.features.includes('modal.participation'))
  assert.ok(spectrum.features.includes('modal.mode-forces'))

  const modal = deriveFemrsRequirements(model, ['modal'])
  assert.equal(modal.features.includes('modal.mode-forces'), false)
})

test('ADR-0076 F-08：auto 在旧原生缺 modal.mode-forces 且 WASM 支持时回退 WASM', async () => {
  const requirement = deriveFemrsRequirements(model, ['response-spectrum'])
  const native = fakeBackend('native', capabilitiesFrom(requirement, ['modal.mode-forces']))
  const wasm = fakeBackend('wasm', capabilitiesFrom(requirement))

  const selection = await selectFemrsBackend({
    backends: [native, wasm],
    policy: 'auto',
    requirement,
  })

  assert.equal(selection.backend.kind, 'wasm')
  assert.match(selection.fallback?.reason ?? '', /modal\.mode-forces/)
})

test('ADR-0076 F-08：显式 native 保留缺模态逐模力的优雅降级语义', async () => {
  const requirement = deriveFemrsRequirements(model, ['response-spectrum'])
  const native = fakeBackend('native', capabilitiesFrom(requirement, ['modal.mode-forces']))

  const selection = await selectFemrsBackend({
    backends: [native],
    policy: 'native',
    requirement,
  })

  assert.equal(selection.backend.kind, 'native')
})

test('ADR-0076 F-08：auto 没有 WASM 时不因可选模态逐模力直接失败', async () => {
  const requirement = deriveFemrsRequirements(model, ['response-spectrum'])
  const native = fakeBackend('native', capabilitiesFrom(requirement, ['modal.mode-forces']))

  const selection = await selectFemrsBackend({
    backends: [native],
    policy: 'auto',
    requirement,
  })

  assert.equal(selection.backend.kind, 'native')
})

test('B-06：只有 subspaceExtra 要求 modal.solver-options；tol / maxIter 不额外要求能力', () => {
  const modalCase = (
    options: { readonly tolerance?: number; readonly maxIter?: number; readonly subspaceExtra?: number },
  ): AnalysisModel => ({
    ...model,
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          massSource: 'dead',
          method: 'eigen',
          ...options,
        },
      },
    ],
  })

  const tolOnly = deriveFemrsRequirements(
    modalCase({ tolerance: 1e-8, maxIter: 120 }),
    ['modal'],
  )
  assert.equal(tolOnly.features.includes('modal.solver-options'), false)

  const subspace = deriveFemrsRequirements(modalCase({ subspaceExtra: 8 }), ['modal'])
  assert.equal(subspace.features.includes('modal.solver-options'), true)

  // 反应谱继承所引用模态工况的参数：即使只请求 response-spectrum，只要它引用的
  // 模态工况请求了 subspaceExtra，也需要能力位（否则要么盲发报 invalid_options，
  // 要么回退到不支持的新调用路径）。
  const spectrum = deriveFemrsRequirements(modalCase({ subspaceExtra: 8 }), [
    'response-spectrum',
  ])
  assert.equal(spectrum.features.includes('modal.solver-options'), true)
})

test('B-06：auto 在旧原生缺 modal.solver-options 且 WASM 支持时回退 WASM', async () => {
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [],
    restraints: [],
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          massSource: 'dead',
          method: 'eigen',
          subspaceExtra: 8,
        },
      },
    ],
  }
  const requirement = deriveFemrsRequirements(model, ['modal'])
  const native = fakeBackend(
    'native',
    capabilitiesFrom(requirement, ['modal.solver-options']),
  )
  const wasm = fakeBackend('wasm', capabilitiesFrom(requirement))

  const selection = await selectFemrsBackend({
    backends: [native, wasm],
    policy: 'auto',
    requirement,
  })
  assert.equal(selection.backend.kind, 'wasm')
  assert.match(selection.fallback?.reason ?? '', /modal\.solver-options/)
})

test('B-06：显式 native 缺 modal.solver-options 时在选择层显式失败（不降级 / 不盲发）', async () => {
  const model: AnalysisModel = {
    dofs: 3,
    nodes: [
      { id: 1, coords: [0, 0, 0] },
      { id: 2, coords: [1, 0, 0] },
    ],
    elements: [],
    restraints: [],
    cases: [
      {
        name: '模态',
        type: 'modal',
        spec: {
          type: 'modal',
          numModes: 3,
          massSource: 'dead',
          method: 'eigen',
          subspaceExtra: 8,
        },
      },
    ],
  }
  const requirement = deriveFemrsRequirements(model, ['modal'])
  const native = fakeBackend(
    'native',
    capabilitiesFrom(requirement, ['modal.solver-options']),
  )
  const wasm = fakeBackend('wasm', capabilitiesFrom(requirement))

  await assert.rejects(
    () =>
      selectFemrsBackend({
        backends: [native, wasm],
        policy: 'native',
        requirement,
      }),
    /缺少本次求解需要的能力.*modal\.solver-options/,
  )
})
