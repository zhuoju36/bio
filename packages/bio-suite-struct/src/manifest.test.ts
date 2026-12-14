import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { STRUCT_SUITE_BUNDLE } from './manifest.ts'
import { createStructSuiteProfile } from './profile.ts'

test('struct suite: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(STRUCT_SUITE_BUNDLE), [])
  const composition = composeBundles({ base: STRUCT_SUITE_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createStructSuiteProfile().id, 'struct')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, STRUCT_SUITE_BUNDLE)
})
