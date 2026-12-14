import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { MODELING_SUITE_BUNDLE } from './manifest.ts'
import { createModelingSuiteProfile } from './profile.ts'

test('modeling suite: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(MODELING_SUITE_BUNDLE), [])
  const composition = composeBundles({ base: MODELING_SUITE_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createModelingSuiteProfile().id, 'modeling')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, MODELING_SUITE_BUNDLE)
})
