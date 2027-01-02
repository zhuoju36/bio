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

test('struct suite 默认不装配多高层特化（ADR-0085：多高层是可选 Addon）', () => {
  const manifests = STRUCT_SUITE_BUNDLE.layers.flatMap((layer) => layer.manifests)
  assert.equal(
    manifests.some((manifest) => manifest.id === 'bio-plugin-struct-multistory'),
    false,
    '默认 struct 套件不得包含多高层特化清单',
  )
  assert.equal(
    STRUCT_SUITE_BUNDLE.capabilities?.includes('struct.specialization.multistory'),
    false,
  )
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.equal(
    pkg.dependencies?.['@building-in-one/bio-plugin-struct-multistory'],
    undefined,
    '默认 struct 套件不得依赖多高层插件',
  )
  assert.equal(
    pkg.dependencies?.['@building-in-one/bio-bundle-addon-struct-multistory'],
    undefined,
    'Addon 是单独发布的包，不应反向被 base 套件依赖',
  )
})

test('struct suite 默认装配结构材料统计插件（ADR-0086，非 Addon）', () => {
  const manifests = STRUCT_SUITE_BUNDLE.layers.flatMap((layer) => layer.manifests)
  const material = manifests.find((manifest) => manifest.id === 'bio-plugin-struct-material-takeoff')
  assert.ok(material, '默认 struct 套件应包含材料统计插件清单')
  assert.equal(material.entry, '@building-in-one/bio-plugin-struct-material-takeoff')
  assert.equal(material.client, './client/index.js')
  assert.deepEqual(material.requires, ['bio-plugin-struct-workbench'])
  assert.equal(
    manifests.some((manifest) => manifest.id.startsWith('bio-bundle-addon-')),
    false,
    '材料统计是默认内置插件，不包装成 Addon',
  )
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.ok(
    pkg.dependencies?.['@building-in-one/bio-plugin-struct-material-takeoff'],
    '默认 struct 套件应依赖材料统计插件',
  )
})

test('struct suite 默认装配结构工程量统计插件（ADR-0105，独立 Ribbon 页签）', () => {
  const manifests = STRUCT_SUITE_BUNDLE.layers.flatMap((layer) => layer.manifests)
  const quantity = manifests.find((manifest) => manifest.id === 'bio-plugin-struct-quantity-takeoff')
  assert.ok(quantity, '默认 struct 套件应包含工程量统计插件清单')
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
    '默认 struct 套件应依赖工程量统计插件',
  )
})
