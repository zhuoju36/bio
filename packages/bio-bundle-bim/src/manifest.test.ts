import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { BIM_BUNDLE } from './manifest.ts'
import { createBimBaseProfile } from './profile.ts'

test('bim Base Bundle: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(BIM_BUNDLE), [])
  const composition = composeBundles({ base: BIM_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createBimBaseProfile().id, 'bim')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, BIM_BUNDLE)
})
