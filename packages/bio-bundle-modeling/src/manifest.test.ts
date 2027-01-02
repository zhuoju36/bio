import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { MODELING_BUNDLE } from './manifest.ts'
import { createModelingBaseProfile } from './profile.ts'

test('modeling Base Bundle: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(MODELING_BUNDLE), [])
  const composition = composeBundles({ base: MODELING_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createModelingBaseProfile().id, 'modeling')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, MODELING_BUNDLE)
})
