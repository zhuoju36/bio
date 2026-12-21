import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

import { ARCH_MASS_ADDON, ARCH_MASS_ADDON_LAYER_ID } from './manifest.ts'
import { createArchSchemeArchMassProfile } from './profile.ts'

test('arch-mass addon：清单是合法的 addon bundle', () => {
  assert.deepEqual(validateBioBundle(ARCH_MASS_ADDON), [])
  assert.equal(ARCH_MASS_ADDON.schemaVersion, 1)
  assert.equal(ARCH_MASS_ADDON.kind, 'addon')
  assert.equal(ARCH_MASS_ADDON.id, 'arch-scheme-arch-mass')
  assert.equal(ARCH_MASS_ADDON.name, '体块')
  assert.equal(ARCH_MASS_ADDON.version, '0.1.0')
  assert.deepEqual(ARCH_MASS_ADDON.publisher, { id: 'bio', official: true, verified: true })
})

test('arch-mass addon：只扩展 arch-scheme 的 0.1.x，且 layer 里是真实插件清单', () => {
  assert.deepEqual(ARCH_MASS_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.equal(ARCH_MASS_ADDON.order, 40, '排在指标 addon（30）之后')
  assert.deepEqual(ARCH_MASS_ADDON.capabilities, ['arch-mass'])
  assert.deepEqual(ARCH_MASS_ADDON.permissions, ['ui.ribbon', 'cad.read', 'cad.write'])
  assert.deepEqual(ARCH_MASS_ADDON.engines, { bio: '>=0.1.0' })
  assert.deepEqual(
    ARCH_MASS_ADDON.layers.map((layer) => layer.bundle),
    [ARCH_MASS_ADDON_LAYER_ID],
  )
  const manifest = ARCH_MASS_ADDON.layers[0]?.manifests[0]
  assert.ok(manifest !== undefined)
  assert.equal(manifest.id, 'bio-plugin-arch-mass')
  assert.equal(manifest.entry, '@building-in-one/bio-plugin-arch-mass')
  assert.equal(manifest.client, './client/index.js')
  assert.deepEqual(manifest.provides, ['arch-mass'])
  assert.deepEqual(manifest.capabilities, ['arch-mass'])
  assert.equal(manifest.trustLevel, 'official')
})

test('arch-mass addon：与 base 组合成功，插件排在 base 的层之后', () => {
  const composition = composeBundles({
    base: ARCH_SCHEME_BUNDLE,
    addons: [ARCH_MASS_ADDON],
  })
  assert.deepEqual(composition.diagnostics, [])
  assert.equal(composition.ok, true)
  assert.ok(composition.profile !== null)
  const layerBundles = composition.profile.layers.map((layer) => layer.bundle)
  assert.equal(layerBundles.at(-1), ARCH_MASS_ADDON_LAYER_ID, 'addon 层必须叠加在 base 之后')
  assert.deepEqual(
    composition.profile.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    [
      'bio-plugin-ai',
      'bio-plugin-speech',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      'bio-plugin-arch-mass',
    ],
  )
  assert.deepEqual(composition.applied, ['arch-scheme', 'arch-scheme-arch-mass'])
  assert.equal(composition.lock?.bundles.at(-1)?.id, 'arch-scheme-arch-mass')
  assert.deepEqual(composition.lock?.capabilities, [
    'ai.chat',
    'ai.speech',
    'arch-mass',
    'bio.command.dock',
    'cad3d',
    'viewport3d',
  ])
})

test('arch-mass addon：createArchSchemeArchMassProfile 与组合器结果一致', () => {
  assert.deepEqual(
    createArchSchemeArchMassProfile(),
    composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [ARCH_MASS_ADDON] }).profile,
  )
})

test('arch-mass addon：bundle.json 与 src/manifest.ts 同源', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  const json = JSON.parse(text)
  assert.deepEqual(json, ARCH_MASS_ADDON, 'bundle.json 漂移了；应由 manifest.ts 重新生成')
  assert.deepEqual(validateBioBundle(json), [])
})
