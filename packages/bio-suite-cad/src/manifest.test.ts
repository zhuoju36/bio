import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { CAD_SUITE_BUNDLE } from './manifest.ts'
import { createCadSuiteProfile } from './profile.ts'

test('cad suite: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(CAD_SUITE_BUNDLE), [])
  const composition = composeBundles({ base: CAD_SUITE_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createCadSuiteProfile().id, 'cad-only')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, CAD_SUITE_BUNDLE)
})
