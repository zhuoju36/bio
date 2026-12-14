import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { BIM_SUITE_BUNDLE } from './manifest.ts'
import { createBimSuiteProfile } from './profile.ts'

test('bim suite: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(BIM_SUITE_BUNDLE), [])
  const composition = composeBundles({ base: BIM_SUITE_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createBimSuiteProfile().id, 'bim')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, BIM_SUITE_BUNDLE)
})
