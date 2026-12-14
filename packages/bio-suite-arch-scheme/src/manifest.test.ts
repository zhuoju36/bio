import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { ARCH_SCHEME_SUITE_BUNDLE } from './manifest.ts'
import { createArchSchemeSuiteProfile } from './profile.ts'

test('arch-scheme suite: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(ARCH_SCHEME_SUITE_BUNDLE), [])
  const composition = composeBundles({ base: ARCH_SCHEME_SUITE_BUNDLE })
  assert.equal(composition.ok, true)
  const profile = createArchSchemeSuiteProfile()
  assert.equal(profile.id, 'arch-scheme')
  assert.equal(profile.layers.length, 8)

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, ARCH_SCHEME_SUITE_BUNDLE)
})
