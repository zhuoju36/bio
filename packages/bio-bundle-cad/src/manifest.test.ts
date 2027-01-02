import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { CAD_BUNDLE } from './manifest.ts'
import { createCadBaseProfile } from './profile.ts'

test('cad Base Bundle: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(CAD_BUNDLE), [])
  const composition = composeBundles({ base: CAD_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createCadBaseProfile().id, 'cad-only')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, CAD_BUNDLE)
})
