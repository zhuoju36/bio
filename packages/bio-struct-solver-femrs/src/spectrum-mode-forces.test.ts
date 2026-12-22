import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { AnalysisModel } from '@building-in-one/bio-struct-analysis'

import type { FemrsModalResult } from './module.ts'
import { spectrumModeForcesOf } from './solver.ts'

const cableModel: AnalysisModel = {
  dofs: 3,
  nodes: [
    { id: 1, coords: [0, 0, 0] },
    { id: 2, coords: [10, 0, 0] },
  ],
  elements: [
    {
      id: 1,
      type: 'cable',
      nodes: [1, 2],
      props: { E: 2e11, A: 1e-3, prestrain: -0.001 },
    },
  ],
  restraints: [],
  cases: [],
}

test('ADR-0076 F-07：内核 elementTypes 的 catenary-cable 对应 Bio IR 的 cable', () => {
  const result: FemrsModalResult = {
    frequencies: new Float64Array([1]),
    eigenvalues: new Float64Array([39.4784176]),
    modes: [new Float64Array(6)],
    iterations: 1,
    converged: true,
    modeForces: {
      included: true,
      elementForcesAvailable: true,
      reactionsAvailable: false,
      elementIds: new Uint32Array([1]),
      elementForceOffsets: new Uint32Array([0, 12]),
      modeElementForces: new Float64Array(12),
      modeElementForceOffsets: new Uint32Array([0, 12]),
      elementTypes: ['catenary-cable'],
      elementBases: ['global'],
      omitted: [{ quantity: 'mode-reactions', reason: 'in test' }],
    },
  }

  const modeForces = spectrumModeForcesOf(result, cableModel)
  const firstMode = modeForces.endForces?.[0]
  assert.ok(firstMode !== undefined)
  assert.deepEqual(Array.from(firstMode.elementIds), [1])
  assert.deepEqual(firstMode.bases, ['global'])
  // 对外仍保持 Bio IR 类型名 cable，而不是内核类型 catenary-cable。
  assert.deepEqual(firstMode.types, ['cable'])
})
