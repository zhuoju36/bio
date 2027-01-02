import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { PV_BUNDLE } from './manifest.ts'
import { createPvBaseProfile } from './profile.ts'

test('pv 基础包：manifest 合法、可独立组合，并与 bundle.json 同源', () => {
  assert.deepEqual(validateBioBundle(PV_BUNDLE), [])
  const composition = composeBundles({ base: PV_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createPvBaseProfile().id, 'pv')
  assert.equal(PV_BUNDLE.layers.some((layer) => layer.layerId === 'pv-layout'), true)
  assert.equal(PV_BUNDLE.layers.some((layer) => layer.layerId === 'pv-study'), true)
  assert.equal(PV_BUNDLE.layers.some((layer) => layer.layerId === 'pv-struct'), false)
  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, PV_BUNDLE)
})
