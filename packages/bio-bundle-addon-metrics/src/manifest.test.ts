import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'

import { METRICS_ADDON, METRICS_ADDON_LAYER_ID } from './manifest.ts'
import { createArchSchemeMetricsProfile } from './profile.ts'

test('metrics addon：清单是合法的 addon bundle', () => {
  assert.deepEqual(validateBioBundle(METRICS_ADDON), [])
  assert.equal(METRICS_ADDON.schemaVersion, 1)
  assert.equal(METRICS_ADDON.kind, 'addon')
  assert.equal(METRICS_ADDON.id, 'arch-scheme-metrics')
  assert.equal(METRICS_ADDON.name, '经济技术指标')
  assert.equal(METRICS_ADDON.version, '0.1.0')
  assert.deepEqual(METRICS_ADDON.publisher, { id: 'bio', official: true, verified: true })
})

test('metrics addon：只扩展 arch-scheme 的 0.1.x，且 layer 里是真实插件清单', () => {
  assert.deepEqual(METRICS_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.equal(METRICS_ADDON.order, 30, '排在日照（10）/场地（20）之后')
  assert.deepEqual(METRICS_ADDON.capabilities, ['metrics'])
  assert.deepEqual(METRICS_ADDON.permissions, ['ui.ribbon', 'cad.read'])
  assert.deepEqual(METRICS_ADDON.engines, { bio: '>=0.1.0' })
  assert.deepEqual(
    METRICS_ADDON.layers.map((layer) => layer.bundle),
    [METRICS_ADDON_LAYER_ID],
  )
  const manifest = METRICS_ADDON.layers[0]?.manifests[0]
  assert.ok(manifest !== undefined)
  assert.equal(manifest.id, 'bio-plugin-metrics')
  assert.equal(manifest.entry, '@building-in-one/bio-plugin-metrics')
  assert.equal(manifest.client, './client/index.js')
  assert.deepEqual(manifest.provides, ['metrics'])
  assert.deepEqual(manifest.capabilities, ['metrics'])
  assert.equal(manifest.trustLevel, 'official')
})

test('metrics addon：与 base 组合成功，插件排在 base 的层之后', () => {
  const composition = composeBundles({
    base: ARCH_SCHEME_BUNDLE,
    addons: [METRICS_ADDON],
  })
  assert.deepEqual(composition.diagnostics, [])
  assert.equal(composition.ok, true)
  assert.ok(composition.profile !== null)
  const layerBundles = composition.profile.layers.map((layer) => layer.bundle)
  assert.equal(layerBundles.at(-1), METRICS_ADDON_LAYER_ID, 'addon 层必须叠加在 base 之后')
  assert.deepEqual(
    composition.profile.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    [
      'bio-plugin-ai',
      'bio-plugin-speech',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      'bio-plugin-metrics',
    ],
  )
  assert.deepEqual(composition.applied, ['arch-scheme', 'arch-scheme-metrics'])
  assert.equal(composition.lock?.bundles.at(-1)?.id, 'arch-scheme-metrics')
  assert.deepEqual(composition.lock?.capabilities, [
    'ai.chat',
    'ai.speech',
    'bio.command.dock',
    'cad3d',
    'metrics',
    'viewport3d',
  ])
})

test('metrics addon：createArchSchemeMetricsProfile 与组合器结果一致', () => {
  assert.deepEqual(
    createArchSchemeMetricsProfile(),
    composeBundles({ base: ARCH_SCHEME_BUNDLE, addons: [METRICS_ADDON] }).profile,
  )
})

test('metrics addon：bundle.json 与 src/manifest.ts 同源', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  const json = JSON.parse(text)
  assert.deepEqual(json, METRICS_ADDON, 'bundle.json 漂移了；应由 manifest.ts 重新生成')
  assert.deepEqual(validateBioBundle(json), [])
})
