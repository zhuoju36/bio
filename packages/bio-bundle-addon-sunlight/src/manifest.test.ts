import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

import { SUNLIGHT_ADDON, SUNLIGHT_ADDON_LAYER_ID } from './manifest.ts'
import { createArchSchemeSunlightProfile } from './profile.ts'

test('sunlight addon：清单是合法的 addon bundle', () => {
  assert.deepEqual(validateBioBundle(SUNLIGHT_ADDON), [])
  assert.equal(SUNLIGHT_ADDON.schemaVersion, 1)
  assert.equal(SUNLIGHT_ADDON.kind, 'addon')
  assert.equal(SUNLIGHT_ADDON.id, 'arch-scheme-sunlight')
  assert.equal(SUNLIGHT_ADDON.name, '日照分析')
  assert.equal(SUNLIGHT_ADDON.version, '0.1.0')
  assert.deepEqual(SUNLIGHT_ADDON.publisher, { id: 'bio', official: true, verified: true })
})

test('sunlight addon：只扩展 arch-scheme 的 0.1.x，且 layer 里是真实插件清单', () => {
  assert.deepEqual(SUNLIGHT_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.deepEqual(SUNLIGHT_ADDON.capabilities, ['sunlight'])
  assert.deepEqual(SUNLIGHT_ADDON.permissions, ['ui.ribbon', 'cad.read'])
  assert.deepEqual(SUNLIGHT_ADDON.engines, { bio: '>=0.1.0' })
  assert.deepEqual(
    SUNLIGHT_ADDON.layers.map((layer) => layer.bundle),
    [SUNLIGHT_ADDON_LAYER_ID],
  )
  const manifest = SUNLIGHT_ADDON.layers[0]?.manifests[0]
  assert.ok(manifest !== undefined)
  assert.equal(manifest.id, 'bio-plugin-sunlight')
  assert.equal(manifest.entry, '@building-in-one/bio-plugin-sunlight')
  assert.equal(manifest.client, './client/index.js')
  assert.deepEqual(manifest.provides, ['sunlight'])
  assert.deepEqual(manifest.capabilities, ['sunlight'])
  assert.equal(manifest.trustLevel, 'official')
})

test('sunlight addon：与 base 组合成功，插件排在 base 的层之后', () => {
  const composition = composeBundles({
    base: ARCH_SCHEME_BUNDLE,
    addons: [SUNLIGHT_ADDON],
  })
  assert.deepEqual(composition.diagnostics, [])
  assert.equal(composition.ok, true)
  assert.ok(composition.profile !== null)
  const layerBundles = composition.profile.layers.map((layer) => layer.bundle)
  assert.equal(layerBundles.at(-1), SUNLIGHT_ADDON_LAYER_ID, 'addon 层必须叠加在 base 之后')
  assert.deepEqual(
    composition.profile.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    [
      'bio-plugin-ai',
      'bio-plugin-speech',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      'bio-plugin-sunlight',
    ],
  )
  assert.deepEqual(composition.applied, ['arch-scheme', 'arch-scheme-sunlight'])
  assert.equal(composition.lock?.bundles.at(-1)?.id, 'arch-scheme-sunlight')
  assert.deepEqual(composition.lock?.capabilities, [
    'ai.chat',
    'ai.speech',
    'bio.command.dock',
    'cad3d',
    'sunlight',
    'viewport3d',
  ])
})

test('sunlight addon：createArchSchemeSunlightProfile 与组合器结果一致', () => {
  assert.deepEqual(
    createArchSchemeSunlightProfile(),
    composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [SUNLIGHT_ADDON] }).profile,
  )
})

test('sunlight addon：bundle.json 与 src/manifest.ts 同源', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  const json = JSON.parse(text)
  assert.deepEqual(json, SUNLIGHT_ADDON, 'bundle.json 漂移了；应由 manifest.ts 重新生成')
  assert.deepEqual(validateBioBundle(json), [])
})
