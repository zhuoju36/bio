import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'
import { STRUCT_SUITE_BUNDLE } from '@building-in-one/bio-suite-struct'

import { STRUCT_MULTISTORY_ADDON, STRUCT_MULTISTORY_ADDON_LAYER_ID } from './manifest.ts'
import { createStructMultistoryProfile } from './profile.ts'

test('multistory addon：清单是合法的 addon bundle，只扩展 struct 的 0.1.x', () => {
  assert.deepEqual(validateBioBundle(STRUCT_MULTISTORY_ADDON), [])
  assert.equal(STRUCT_MULTISTORY_ADDON.kind, 'addon')
  assert.equal(STRUCT_MULTISTORY_ADDON.id, 'struct-multistory')
  assert.equal(STRUCT_MULTISTORY_ADDON.name, '多高层结构')
  assert.equal(STRUCT_MULTISTORY_ADDON.version, '0.1.0')
  assert.deepEqual(STRUCT_MULTISTORY_ADDON.publisher, {
    id: 'bio',
    official: true,
    verified: true,
  })
  assert.deepEqual(STRUCT_MULTISTORY_ADDON.extends, { bundle: 'struct', range: '^0.1.0' })
  assert.deepEqual(STRUCT_MULTISTORY_ADDON.capabilities, ['struct.specialization.multistory'])
  assert.deepEqual(STRUCT_MULTISTORY_ADDON.permissions, [
    'ui.ribbon',
    'struct.read',
    'struct.write',
  ])
  assert.deepEqual(STRUCT_MULTISTORY_ADDON.engines, { bio: '>=0.1.0' })
  assert.deepEqual(
    STRUCT_MULTISTORY_ADDON.layers.map((layer) => layer.bundle),
    [STRUCT_MULTISTORY_ADDON_LAYER_ID],
  )
  const manifest = STRUCT_MULTISTORY_ADDON.layers[0]?.manifests[0]
  assert.ok(manifest !== undefined)
  assert.equal(manifest.id, 'bio-plugin-struct-multistory')
  assert.equal(manifest.entry, '@building-in-one/bio-plugin-struct-multistory')
  assert.equal(manifest.client, './client/index.js')
  assert.deepEqual(manifest.provides, ['structSpecializations', 'structMetrics'])
  assert.deepEqual(manifest.capabilities, ['struct.specialization.multistory'])
  assert.deepEqual(manifest.requires, ['bio-plugin-struct-workbench'])
  assert.equal(manifest.trustLevel, 'official')
})

test('multistory addon：与 struct base 组合成功，addon 层排在 base 之后', () => {
  const composition = composeBundles({
    base: STRUCT_SUITE_BUNDLE,
    addons: [STRUCT_MULTISTORY_ADDON],
  })
  assert.deepEqual(composition.diagnostics, [])
  assert.equal(composition.ok, true)
  assert.ok(composition.profile !== null)
  const layerBundles = composition.profile.layers.map((layer) => layer.bundle)
  assert.equal(layerBundles.at(-1), STRUCT_MULTISTORY_ADDON_LAYER_ID, 'addon 层必须叠加在 base 之后')
  const manifestIds = composition.profile.layers.flatMap((layer) =>
    layer.manifests.map((manifest) => manifest.id),
  )
  assert.equal(manifestIds.includes('bio-plugin-struct-multistory'), true)
  assert.equal(
    manifestIds.includes('bio-plugin-struct-workbench'),
    true,
    'base struct 仍包含工作台',
  )
  assert.deepEqual(composition.applied, ['struct', 'struct-multistory'])
  assert.equal(composition.lock?.bundles.at(-1)?.id, 'struct-multistory')
})

test('multistory addon：createStructMultistoryProfile 与组合器结果一致', () => {
  assert.deepEqual(
    createStructMultistoryProfile(),
    composeBundles({ base: STRUCT_SUITE_BUNDLE, addons: [STRUCT_MULTISTORY_ADDON] }).profile,
  )
})

test('multistory addon：bundle.json 与 src/manifest.ts 同源', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  const json = JSON.parse(text)
  assert.deepEqual(json, STRUCT_MULTISTORY_ADDON, 'bundle.json 漂移了；应由 manifest.ts 重新生成')
  assert.deepEqual(validateBioBundle(json), [])
})
