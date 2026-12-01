import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginManifest, ProfileLayer } from '@building-in-one/bio-core'

import type { BioBundleManifest } from './types.ts'
import { validateBioBundle } from './validate.ts'

function plugin(id: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return { id, entry: `@building-in-one/${id}`, ...extra }
}

function layer(bundle: string, manifests: readonly PluginManifest[]): ProfileLayer {
  return { bundle, manifests }
}

/** 一个合法的 base 清单；测试用 `{ ...BASE, field: ... }` 制造非法输入。 */
const BASE: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'base',
  id: 'arch-scheme',
  name: '建筑方案',
  description: '建筑方案三维设计',
  version: '0.1.0',
  publisher: { id: 'bio', name: 'BiO 官方', official: true, verified: true },
  layers: [
    layer('@building-in-one/bio-bundle-ai', [plugin('bio-plugin-ai')]),
    layer('@building-in-one/bio-bundle-arch', [plugin('bio-plugin-cad3d')]),
  ],
  capabilities: ['cad3d', 'ai.chat'],
  permissions: ['ui.ribbon', 'cad.write'],
  engines: { bio: '>=0.1.0' },
}

/** 一个合法的 addon 清单（extends + profile.override + overrides）。 */
const ADDON: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'office-addon',
  name: '办公 addon',
  version: '0.2.0',
  publisher: { id: 'acme' },
  extends: { bundle: 'arch-scheme', range: '>=0.1.0' },
  layers: [layer('@building-in-one/bio-bundle-ai', [plugin('bio-plugin-ai-office')])],
  capabilities: ['office.layout'],
  permissions: ['ui.ribbon', 'profile.override'],
  overrides: ['@building-in-one/bio-bundle-ai'],
  order: 10,
}

function pathsOf(manifest: unknown): string[] {
  return validateBioBundle(manifest).map((issue) => issue.path)
}

test('校验：合法 base 无问题', () => {
  assert.deepEqual(validateBioBundle(BASE), [])
})

test('校验：合法 addon（extends 对象 + range + overrides）无问题', () => {
  assert.deepEqual(validateBioBundle(ADDON), [])
})

test('校验：extends 字符串形式合法', () => {
  assert.deepEqual(validateBioBundle({ ...ADDON, extends: 'arch-scheme' }), [])
})

test('校验：schemaVersion 必须是 1', () => {
  assert.deepEqual(pathsOf({ ...BASE, schemaVersion: 2 }), ['schemaVersion'])
})

test('校验：kind 只能是 base / addon', () => {
  assert.deepEqual(pathsOf({ ...BASE, kind: 'plugin' }), ['kind'])
})

test('校验：bundle id 格式非法', () => {
  for (const id of ['', 'Arch Scheme', 'Arch', '-arch', 'arch-scheme!']) {
    assert.ok(pathsOf({ ...BASE, id }).includes('id'), JSON.stringify(id))
  }
})

test('校验：version 必须是合法 semver', () => {
  for (const version of ['', 'v0.1.0', '0.1', 'x.y.z']) {
    assert.ok(pathsOf({ ...BASE, version }).includes('version'), JSON.stringify(version))
  }
})

test('校验：publisher 缺失、缺 id、official 非布尔', () => {
  assert.deepEqual(pathsOf({ ...BASE, publisher: undefined }), ['publisher'])
  assert.ok(pathsOf({ ...BASE, publisher: {} }).includes('publisher.id'))
  assert.ok(pathsOf({ ...BASE, publisher: { id: 'bio', official: 'yes' } }).includes('publisher.official'))
})

test('校验：extends 对象格式非法', () => {
  assert.ok(pathsOf({ ...ADDON, extends: { bundle: '' } }).includes('extends.bundle'))
  assert.ok(pathsOf({ ...ADDON, extends: { bundle: 'arch-scheme', range: 'nope' } }).includes('extends.range'))
  assert.ok(pathsOf({ ...ADDON, extends: 42 }).includes('extends'))
})

test('校验：layers 必须是数组、layer id 不能为空', () => {
  assert.ok(pathsOf({ ...BASE, layers: 'nope' }).includes('layers'))
  assert.ok(pathsOf({ ...BASE, layers: [{ bundle: '', manifests: [] }] }).includes('layers[0].bundle'))
})

test('校验：同一个 bundle 内 layer id 唯一', () => {
  const duplicated = {
    ...BASE,
    layers: [layer('@building-in-one/bio-bundle-ai', []), layer('@building-in-one/bio-bundle-ai', [])],
  }
  assert.ok(pathsOf(duplicated).includes('layers[1].bundle'))
})

test('校验：同一个 bundle 内 manifest id 唯一', () => {
  const sameLayer = {
    ...BASE,
    layers: [layer('@building-in-one/bio-bundle-ai', [plugin('bio-plugin-ai'), plugin('bio-plugin-ai')])],
  }
  assert.ok(pathsOf(sameLayer).includes('layers[0].manifests[1].id'))

  const crossLayer = {
    ...BASE,
    layers: [
      layer('@building-in-one/bio-bundle-ai', [plugin('bio-plugin-ai')]),
      layer('@building-in-one/bio-bundle-arch', [plugin('bio-plugin-ai')]),
    ],
  }
  assert.ok(pathsOf(crossLayer).includes('layers[1].manifests[0].id'))
})

test('校验：插件 manifest 必须有 id 和 entry', () => {
  const invalid = {
    ...BASE,
    layers: [layer('@building-in-one/bio-bundle-ai', [{ id: '', entry: '' } as PluginManifest])],
  }
  const paths = pathsOf(invalid)
  assert.ok(paths.includes('layers[0].manifests[0].id'))
  assert.ok(paths.includes('layers[0].manifests[0].entry'))
})

test('校验：capabilities 不能含空串', () => {
  assert.ok(pathsOf({ ...BASE, capabilities: ['cad3d', ''] }).includes('capabilities[1]'))
})

test('校验：overrides 必须带 profile.override 权限', () => {
  const withoutPermission = { ...ADDON, permissions: ['ui.ribbon'] }
  assert.ok(pathsOf(withoutPermission).includes('overrides'))
})

test('校验：空 overrides 不需要 profile.override 权限', () => {
  assert.deepEqual(validateBioBundle({ ...BASE, overrides: [] }), [])
})

test('校验：conflicts 不能包含自身', () => {
  assert.ok(pathsOf({ ...BASE, conflicts: ['arch-scheme'] }).includes('conflicts'))
})

test('校验：engines.bio 必须是合法范围', () => {
  assert.ok(pathsOf({ ...BASE, engines: { bio: 'nope' } }).includes('engines.bio'))
  assert.ok(pathsOf({ ...BASE, engines: 'nope' }).includes('engines'))
})

test('校验：order 必须是有限数字', () => {
  assert.ok(pathsOf({ ...BASE, order: 'first' }).includes('order'))
  assert.ok(pathsOf({ ...BASE, order: Number.NaN }).includes('order'))
})

test('校验：非对象输入不抛异常，返回一条根问题', () => {
  for (const input of [null, undefined, 42, 'bundle', []]) {
    const issues = validateBioBundle(input)
    assert.equal(issues.length, 1, JSON.stringify(input))
    assert.equal(issues[0]?.path, '')
  }
})

test('校验：畸形结构不抛异常，逐条报问题而不是崩溃', () => {
  const malformed = {
    schemaVersion: 1,
    kind: 'base',
    id: 'garbage',
    name: '垃圾清单',
    version: '0.1.0',
    publisher: { id: 'publisher', official: 'yes' },
    layers: [
      null,
      42,
      { bundle: 'layer', manifests: [null, { id: 1 }] },
    ],
    capabilities: [1, ''],
    permissions: 'nope',
    overrides: 42,
    conflicts: {},
    engines: { bio: 3 },
    order: Number.NaN,
  }

  // 直接调用：如果校验器抛 TypeError，这里就会红——这比"断言不抛"更能暴露问题。
  const issues = validateBioBundle(malformed)
  const paths = issues.map((issue) => issue.path)
  for (const expected of [
    'publisher.official',
    'layers[0]',
    'layers[1]',
    'layers[2].manifests[0]',
    'capabilities[0]',
    'capabilities[1]',
    'permissions',
    'overrides',
    'conflicts',
    'engines.bio',
    'order',
  ]) {
    assert.ok(paths.includes(expected), `应报告 ${expected}；实际：${paths.join(' / ')}`)
  }
})
