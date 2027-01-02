import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

import { STRUCT_BUNDLE } from './manifest.ts'
import { createStructBaseProfile } from './profile.ts'

test('struct Base Bundle: manifest valid, composes cleanly, and matches bundle.json', () => {
  assert.deepEqual(validateBioBundle(STRUCT_BUNDLE), [])
  const composition = composeBundles({ base: STRUCT_BUNDLE })
  assert.equal(composition.ok, true)
  assert.equal(createStructBaseProfile().id, 'struct')

  const diskJson = JSON.parse(readFileSync(new URL('../bundle.json', import.meta.url), 'utf8'))
  assert.deepEqual(diskJson, STRUCT_BUNDLE)
})

test('struct Base Bundle 默认不装配多高层特化（ADR-0085：多高层是可选 Addon）', () => {
  const manifests = STRUCT_BUNDLE.layers.flatMap((layer) => layer.manifests)
  assert.equal(
    manifests.some((manifest) => manifest.id === 'bio-plugin-struct-multistory'),
    false,
    '默认 struct Base Bundle 不得包含多高层特化清单',
  )
  assert.equal(
    STRUCT_BUNDLE.capabilities?.includes('struct.specialization.multistory'),
    false,
  )
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.equal(
    pkg.dependencies?.['@building-in-one/bio-plugin-struct-multistory'],
    undefined,
    '默认 struct Base Bundle 不得依赖多高层插件',
  )
  assert.equal(
    pkg.dependencies?.['@building-in-one/bio-bundle-addon-struct-multistory'],
    undefined,
    'Addon 是单独发布的包，不应反向被 base Base Bundle 依赖',
  )
})

test('struct Base Bundle 默认装配结构工程量统计插件（ADR-0105，独立 Ribbon 页签）', () => {
  const manifests = STRUCT_BUNDLE.layers.flatMap((layer) => layer.manifests)
  const quantity = manifests.find((manifest) => manifest.id === 'bio-plugin-struct-quantity-takeoff')
  assert.ok(quantity, '默认 struct Base Bundle 应包含工程量统计插件清单')
  assert.equal(quantity.entry, '@building-in-one/bio-plugin-struct-quantity-takeoff')
  assert.equal(quantity.client, './client/index.js')
  assert.deepEqual(quantity.requires, ['bio-plugin-struct-workbench'])
  assert.equal(
    manifests.some((manifest) => manifest.id.startsWith('bio-bundle-addon-')),
    false,
    '工程量统计是默认内置插件，不包装成 Addon',
  )
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.ok(
    pkg.dependencies?.['@building-in-one/bio-plugin-struct-quantity-takeoff'],
    '默认 struct Base Bundle 应依赖工程量统计插件',
  )
})
