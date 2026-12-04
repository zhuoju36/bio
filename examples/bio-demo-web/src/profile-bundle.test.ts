/**
 * P230 抽取回归：demo 的 `arch-scheme` 现在由**官方 base bundle 组合**。
 *
 * 这里只钉一件事：抽取没有改变语义。组合结果与 P167 手写版逐字段相等，
 * `PROFILES` 顺序与 `findProfile` 不变；否则装配报告顺序、既有 profile-switch
 * 测试和 UI 的能力推导都会跟着漂移。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { composeBundles } from '@building-in-one/bio-bundle'
import { ARCH_SCHEME_BUNDLE, createArchSchemeProfile } from '@building-in-one/bio-bundle-arch-scheme'
import type { BioProfile } from '@building-in-one/bio-core'

import { ARCH_SCHEME_PROFILE, BIM_PROFILE, MODELING_PROFILE, PROFILES, findProfile } from './profiles.ts'

/** P167 手写、P230 抽成 bundle、Phase 6 增加视口薄插件后的期望 profile（逐字段冻结）。 */
const LEGACY_ARCH_SCHEME_PROFILE: BioProfile = {
  id: 'arch-scheme',
  name: '建筑方案',
  description: '建筑方案三维设计：三维 CAD + AI 助手；不含结构 / CAD2D',
  layers: [
    {
      bundle: '@building-in-one/bio-bundle-ai',
      manifests: [
        {
          id: 'bio-plugin-ai',
          entry: '@building-in-one/bio-plugin-ai',
          name: 'AI 助手',
          trustLevel: 'official',
          provides: ['ai'],
          capabilities: ['ai.chat'],
          client: './client/index.js',
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-command',
      manifests: [
        {
          id: 'bio-plugin-command',
          entry: '@building-in-one/bio-plugin-command',
          name: '命令运行时',
          trustLevel: 'official',
          capabilities: ['bio.command.dock'],
          client: './client/index.js',
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-viewport',
      manifests: [
        {
          id: 'bio-plugin-viewport',
          entry: '@building-in-one/bio-plugin-viewport',
          name: '三维视口',
          trustLevel: 'official',
          provides: ['viewport3d'],
          capabilities: ['viewport3d'],
          client: './client/index.js',
        },
      ],
    },
    {
      bundle: '@building-in-one/bio-bundle-arch',
      manifests: [
        {
          id: 'bio-plugin-cad3d',
          entry: '@building-in-one/bio-plugin-cad3d',
          name: '三维 CAD',
          trustLevel: 'official',
          provides: ['cad3d'],
          capabilities: ['cad3d'],
          client: './client/index.js',
        },
      ],
    },
  ],
}

test('demo：arch-scheme 由 base bundle 组合，与旧手写 profile 逐字段相等', () => {
  assert.deepEqual(ARCH_SCHEME_PROFILE, LEGACY_ARCH_SCHEME_PROFILE)
  assert.deepEqual(
    ARCH_SCHEME_PROFILE,
    composeBundles({ base: ARCH_SCHEME_BUNDLE }).profile,
    'demo 必须走通用组合器，而不是另一份手写清单',
  )
  assert.deepEqual(createArchSchemeProfile(), LEGACY_ARCH_SCHEME_PROFILE)
})

test('demo：arch-scheme 的层顺序是 AI → 命令运行时 → 三维视口 → 三维 CAD（装配报告顺序）', () => {
  assert.deepEqual(
    ARCH_SCHEME_PROFILE.layers.map((layer) => layer.bundle),
    [
      '@building-in-one/bio-bundle-ai',
      '@building-in-one/bio-bundle-command',
      '@building-in-one/bio-bundle-viewport',
      '@building-in-one/bio-bundle-arch',
    ],
  )
  assert.deepEqual(
    ARCH_SCHEME_PROFILE.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    ['bio-plugin-ai', 'bio-plugin-command', 'bio-plugin-viewport', 'bio-plugin-cad3d'],
  )
})

test('demo：PROFILES 顺序与 findProfile 不变', () => {
  assert.deepEqual(
    PROFILES.map((profile) => profile.id),
    ['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim'],
  )
  assert.equal(findProfile('arch-scheme'), ARCH_SCHEME_PROFILE)
  assert.equal(PROFILES[2], ARCH_SCHEME_PROFILE, 'PROFILES 里仍是同一个归档对象')
  assert.equal(findProfile('bim'), BIM_PROFILE)
})

test('demo：bim profile 只读装配（IFC + BIM + 视口 + AI + 文件），不含 CAD/结构', () => {
  assert.equal(BIM_PROFILE.id, 'bim')
  assert.equal(BIM_PROFILE.name, 'BIM 查看')
  const ids = BIM_PROFILE.layers.flatMap((layer) =>
    layer.manifests.map((manifest) => manifest.id),
  )
  assert.deepEqual(ids, [
    'bio-plugin-ai',
    'bio-plugin-viewport',
    'bio-plugin-ifc',
    'bio-plugin-bim',
    'bio-plugin-files',
  ])
  for (const forbidden of ['bio-plugin-cad', 'bio-plugin-cad3d', 'bio-plugin-struct-workbench']) {
    assert.equal(ids.includes(forbidden), false, `bim 不能装 ${forbidden}`)
  }
  const bim = BIM_PROFILE.layers
    .flatMap((layer) => layer.manifests)
    .find((manifest) => manifest.id === 'bio-plugin-bim')
  assert.ok(bim !== undefined)
  assert.equal(bim.entry, '@building-in-one/bio-plugin-bim')
  assert.equal(bim.client, './client/index.js')
  assert.deepEqual(bim.provides, ['bim'])
  assert.deepEqual(bim.capabilities, ['bim.view'])
  assert.deepEqual(bim.requires, ['bio-plugin-ifc'])
  const ifc = BIM_PROFILE.layers
    .flatMap((layer) => layer.manifests)
    .find((manifest) => manifest.id === 'bio-plugin-ifc')
  assert.ok(ifc !== undefined)
  assert.deepEqual(ifc.provides, ['ifc'])
  assert.deepEqual(ifc.capabilities, ['ifc.read', 'ifc.geometry'])
})

test('demo：arch-scheme 的 capability 集合仍能从 bundle lock 读到', () => {
  const lock = composeBundles({ base: ARCH_SCHEME_BUNDLE }).lock
  assert.deepEqual(lock?.capabilities, [
    'ai.chat',
    'bio.command.dock',
    'cad3d',
    'viewport3d',
  ])
  assert.equal(lock?.generatedAt, undefined, 'lock 不写时间戳，保证可比较')
  assert.deepEqual(lock?.bundles, [
    { id: 'arch-scheme', version: '0.1.0', publisherId: 'bio', kind: 'base' },
  ])
})

test('demo：modeling 与 arch-scheme 插件组合完全一致，仅身份不同', () => {
  assert.equal(MODELING_PROFILE.id, 'modeling')
  assert.equal(MODELING_PROFILE.name, '三维建模')
  assert.deepEqual(MODELING_PROFILE.layers, ARCH_SCHEME_PROFILE.layers)
  assert.equal(findProfile('modeling'), MODELING_PROFILE)
})
