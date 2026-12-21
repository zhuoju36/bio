/**
 * P230 抽取回归：demo 的 `arch-scheme` 现在由**官方 base bundle 组合**。
 *
 * 这里只钉一件事：抽取没有改变语义。组合结果与 P167 手写版逐字段相等，
 * `PROFILES` 顺序与 `findProfile` 不变；否则装配报告顺序、既有 profile-switch
 * 测试和 UI 的能力推导都会跟着漂移。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ARCH_MASS_ADDON } from '@building-in-one/bio-bundle-addon-arch-mass'
import { composeBundles } from '@building-in-one/bio-bundle'
import { METRICS_ADDON } from '@building-in-one/bio-bundle-addon-metrics'
import { SITE_ADDON } from '@building-in-one/bio-bundle-addon-site'
import { SUNLIGHT_ADDON } from '@building-in-one/bio-bundle-addon-sunlight'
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
        {
          id: 'bio-plugin-speech',
          entry: '@building-in-one/bio-plugin-speech',
          name: '语音识别',
          trustLevel: 'official',
          provides: ['speech'],
          capabilities: ['ai.speech'],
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
    {
      // ADR-0064 M1：日照分析是**官方 addon**，叠在 base 之后。
      bundle: '@building-in-one/bio-bundle-addon-sunlight',
      manifests: [
        {
          id: 'bio-plugin-sunlight',
          entry: '@building-in-one/bio-plugin-sunlight',
          name: '日照分析',
          trustLevel: 'official',
          provides: ['sunlight'],
          capabilities: ['sunlight'],
          client: './client/index.js',
        },
      ],
    },
    {
      // ADR-0065 M0：场地规划是第二个**官方 addon**，叠在日照之后。
      bundle: '@building-in-one/bio-bundle-addon-site',
      manifests: [
        {
          id: 'bio-plugin-site',
          entry: '@building-in-one/bio-plugin-site',
          name: '场地规划',
          trustLevel: 'official',
          provides: ['site'],
          capabilities: ['site'],
          client: './client/index.js',
        },
      ],
    },
    {
      // ADR-0067 M1：经济技术指标是第三个**官方 addon**，叠在场地之后。
      bundle: '@building-in-one/bio-bundle-addon-metrics',
      manifests: [
        {
          id: 'bio-plugin-metrics',
          entry: '@building-in-one/bio-plugin-metrics',
          name: '经济技术指标',
          trustLevel: 'official',
          provides: ['metrics'],
          capabilities: ['metrics'],
          client: './client/index.js',
        },
      ],
    },
    {
      // ADR-0066 M1：体块语义是第四个**官方 addon**，叠在指标之后。
      bundle: '@building-in-one/bio-bundle-addon-arch-mass',
      manifests: [
        {
          id: 'bio-plugin-arch-mass',
          entry: '@building-in-one/bio-plugin-arch-mass',
          name: '体块',
          trustLevel: 'official',
          provides: ['arch-mass'],
          capabilities: ['arch-mass'],
          client: './client/index.js',
        },
      ],
    },
  ],
}

test('demo：arch-scheme 由 base bundle + 日照/场地/指标/体块 addon 组合，与预期 profile 逐字段相等', () => {
  assert.deepEqual(ARCH_SCHEME_PROFILE, LEGACY_ARCH_SCHEME_PROFILE)
  assert.deepEqual(
    ARCH_SCHEME_PROFILE,
    composeBundles({
      base: ARCH_SCHEME_BUNDLE,
      addons: [SUNLIGHT_ADDON, SITE_ADDON, METRICS_ADDON, ARCH_MASS_ADDON],
    }).profile,
    'demo 必须走通用组合器（base + addon），而不是另一份手写清单',
  )
  assert.deepEqual(
    createArchSchemeProfile(),
    composeBundles({ base: ARCH_SCHEME_BUNDLE }).profile,
    'arch-scheme base 包本身只组合 base（日照/场地是 addon，不属于 base）',
  )
})

test('demo：arch-scheme 的层顺序是 AI → 命令运行时 → 三维视口 → 三维 CAD → 日照 → 场地 → 指标 → 体块（装配报告顺序）', () => {
  assert.deepEqual(
    ARCH_SCHEME_PROFILE.layers.map((layer) => layer.bundle),
    [
      '@building-in-one/bio-bundle-ai',
      '@building-in-one/bio-bundle-command',
      '@building-in-one/bio-bundle-viewport',
      '@building-in-one/bio-bundle-arch',
      '@building-in-one/bio-bundle-addon-sunlight',
      '@building-in-one/bio-bundle-addon-site',
      '@building-in-one/bio-bundle-addon-metrics',
      '@building-in-one/bio-bundle-addon-arch-mass',
    ],
  )
  assert.deepEqual(
    ARCH_SCHEME_PROFILE.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    [
      'bio-plugin-ai',
      'bio-plugin-speech',
      'bio-plugin-command',
      'bio-plugin-viewport',
      'bio-plugin-cad3d',
      'bio-plugin-sunlight',
      'bio-plugin-site',
      'bio-plugin-metrics',
      'bio-plugin-arch-mass',
    ],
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
    'bio-plugin-speech',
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
    'ai.speech',
    'bio.command.dock',
    'cad3d',
    'viewport3d',
  ])
  assert.equal(lock?.generatedAt, undefined, 'lock 不写时间戳，保证可比较')
  assert.deepEqual(lock?.bundles, [
    { id: 'arch-scheme', version: '0.1.0', publisherId: 'bio', kind: 'base' },
  ])
})

test('demo：modeling 是独立装配，与 arch-scheme 的 base 一致但不含日照/场地/指标/体块 addon', () => {
  assert.equal(MODELING_PROFILE.id, 'modeling')
  assert.equal(MODELING_PROFILE.name, '三维建模')
  // 语义变了：不再共享 arch-scheme 的 layers 数组（浅拷贝已移除），
  // 内容也不再相同——arch-scheme 多了日照/场地/指标/体块四个 addon 层。
  assert.notEqual(
    MODELING_PROFILE.layers,
    ARCH_SCHEME_PROFILE.layers,
    'modeling 必须有自己的 layers 数组：arch-scheme 的 addon 不得自动泄漏',
  )
  assert.deepEqual(
    MODELING_PROFILE.layers,
    ARCH_SCHEME_PROFILE.layers.slice(0, 4),
    'modeling 的层 = arch-scheme base 的四层（AI → 命令 → 视口 → 三维 CAD）',
  )
  assert.deepEqual(
    MODELING_PROFILE.layers.map((layer) => layer.bundle),
    [
      '@building-in-one/bio-bundle-ai',
      '@building-in-one/bio-bundle-command',
      '@building-in-one/bio-bundle-viewport',
      '@building-in-one/bio-bundle-arch',
    ],
  )
  assert.deepEqual(
    MODELING_PROFILE.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    ['bio-plugin-ai', 'bio-plugin-speech', 'bio-plugin-command', 'bio-plugin-viewport', 'bio-plugin-cad3d'],
  )
  // 身份字段只有四个：不再从 arch-scheme 带任何其它字段过来。
  assert.deepEqual(Object.keys(MODELING_PROFILE).sort(), ['description', 'id', 'layers', 'name'])
  assert.equal(findProfile('modeling'), MODELING_PROFILE)
})

test('demo：arch-scheme 的真实日照/场地/指标/体块 addon 不会泄漏到 modeling', () => {
  // ADR-0064 M1 / ADR-0065 M0 / ADR-0067 M1：用**真实**的官方 addon（不是替身）
  // 组合，证明两件事：
  //  1. addon 真的能叠到 arch-scheme 上（组合诊断为空、插件在列表里）；
  //  2. modeling 是独立装配——它不会因为 arch-scheme 叠了 addon 而多出这些能力。
  assert.equal(SUNLIGHT_ADDON.kind, 'addon')
  assert.equal(SUNLIGHT_ADDON.id, 'arch-scheme-sunlight')
  assert.deepEqual(SUNLIGHT_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.equal(SITE_ADDON.kind, 'addon')
  assert.equal(SITE_ADDON.id, 'arch-scheme-site')
  assert.deepEqual(SITE_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.equal(METRICS_ADDON.kind, 'addon')
  assert.equal(METRICS_ADDON.id, 'arch-scheme-metrics')
  assert.deepEqual(METRICS_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })
  assert.equal(ARCH_MASS_ADDON.kind, 'addon')
  assert.equal(ARCH_MASS_ADDON.id, 'arch-scheme-arch-mass')
  assert.deepEqual(ARCH_MASS_ADDON.extends, { bundle: 'arch-scheme', range: '^0.1.0' })

  const composed = composeBundles({
    base: ARCH_SCHEME_BUNDLE,
    addons: [SUNLIGHT_ADDON, SITE_ADDON, METRICS_ADDON, ARCH_MASS_ADDON],
  })
  assert.deepEqual(composed.diagnostics, [])
  assert.ok(composed.profile !== null)
  const archLayers = composed.profile.layers
  assert.equal(
    archLayers.at(-1)?.bundle,
    '@building-in-one/bio-bundle-addon-arch-mass',
    'addon 层必须叠加在 base 的层之后（装配报告顺序 = 装配顺序）',
  )
  const archIds = archLayers.flatMap((layer) =>
    layer.manifests.map((manifest) => manifest.id),
  )
  assert.ok(archIds.includes('bio-plugin-sunlight'), '日照 addon 应出现在 arch-scheme 组合里')
  assert.ok(archIds.includes('bio-plugin-site'), '场地 addon 应出现在 arch-scheme 组合里')
  assert.ok(archIds.includes('bio-plugin-metrics'), '指标 addon 应出现在 arch-scheme 组合里')
  assert.ok(archIds.includes('bio-plugin-arch-mass'), '体块 addon 应出现在 arch-scheme 组合里')
  // demo 的 ARCH_SCHEME_PROFILE 必须就是这条真实组合路径的产物。
  assert.deepEqual(ARCH_SCHEME_PROFILE, composed.profile)

  const modelingIds = MODELING_PROFILE.layers.flatMap((layer) =>
    layer.manifests.map((manifest) => manifest.id),
  )
  for (const forbidden of [
    'bio-plugin-sunlight',
    'bio-plugin-site',
    'bio-plugin-metrics',
    'bio-plugin-arch-mass',
  ]) {
    assert.equal(
      modelingIds.includes(forbidden),
      false,
      `modeling 是独立装配：arch-scheme 的 addon（${forbidden}）不能自动出现在纯三维建模里`,
    )
  }
})
