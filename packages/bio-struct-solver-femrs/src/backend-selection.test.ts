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
