import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'
import type { BioProfile } from '@building-in-one/bio-bundle'

import { ARCH_SCHEME_BUNDLE } from './manifest.ts'
import { createArchSchemeProfile } from './profile.ts'

/**
 * 期望的 `ARCH_SCHEME_PROFILE`（P167 手写、P230 抽成 bundle、Phase 6 增加视口层）。
 *
 * 组合结果必须与它**逐字段相等**——层名、层顺序、manifest 字段、描述都不能
 * 漂移，否则装配报告顺序或既有测试会变。这个字面量就是"清单没有漂移"的钉子；
 * Phase 6 只增加 `bio-bundle-viewport` 一层，其余字段不动。
 */
const EXPECTED_PROFILE: BioProfile = {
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
  ],
}

test('arch base：清单是合法的 base bundle', () => {
  assert.deepEqual(validateBioBundle(ARCH_SCHEME_BUNDLE), [])
  assert.equal(ARCH_SCHEME_BUNDLE.schemaVersion, 1)
  assert.equal(ARCH_SCHEME_BUNDLE.kind, 'base')
  assert.equal(ARCH_SCHEME_BUNDLE.id, 'arch-scheme')
  assert.equal(ARCH_SCHEME_BUNDLE.name, '建筑方案')
  assert.equal(ARCH_SCHEME_BUNDLE.version, '0.1.0')
})

test('arch base：发布者与面向宿主的元数据', () => {
  assert.deepEqual(ARCH_SCHEME_BUNDLE.publisher, { id: 'bio', official: true, verified: true })
  assert.deepEqual(ARCH_SCHEME_BUNDLE.capabilities, [
    'cad3d',
    'ai.chat',
    'ai.speech',
    'bio.command.dock',
    'viewport3d',
  ])
  assert.deepEqual(ARCH_SCHEME_BUNDLE.permissions, [
    'ui.ribbon',
    'cad.read',
    'cad.write',
    'ai.tools',
  ])
  assert.deepEqual(ARCH_SCHEME_BUNDLE.engines, { bio: '>=0.1.0' })
})

test('arch base：层顺序是 AI → 命令运行时 → 三维视口 → 三维 CAD，且沿用既有 layer 标签', () => {
  assert.deepEqual(
    ARCH_SCHEME_BUNDLE.layers.map((layer) => layer.bundle),
    [
      '@building-in-one/bio-bundle-ai',
      '@building-in-one/bio-bundle-command',
      '@building-in-one/bio-bundle-viewport',
      '@building-in-one/bio-bundle-arch',
    ],
    'P344 命令运行时在 CAD 之前；Phase 6 视口薄插件也在 CAD 之前（能力先声明）',
  )
  assert.deepEqual(ARCH_SCHEME_BUNDLE.layers.flatMap((layer) => layer.manifests.map((m) => m.id)), [
    'bio-plugin-ai',
    'bio-plugin-speech',
    'bio-plugin-command',
    'bio-plugin-viewport',
    'bio-plugin-cad3d',
  ])
})

test('arch base：createArchSchemeProfile 与旧 ARCH_SCHEME_PROFILE 逐字段相等', () => {
  assert.deepEqual(createArchSchemeProfile(), EXPECTED_PROFILE)
})

test('arch base：base 单独组合出 profile / lock', () => {
  const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE })

  assert.equal(composition.ok, true)
  assert.deepEqual(composition.diagnostics, [])
  assert.deepEqual(composition.profile, EXPECTED_PROFILE)
  assert.deepEqual(composition.applied, ['arch-scheme'])
  assert.deepEqual(composition.lock?.capabilities, [
    'ai.chat',
    'ai.speech',
    'bio.command.dock',
    'cad3d',
    'viewport3d',
  ])
  assert.deepEqual(composition.lock?.layers, [
    {
      id: '@building-in-one/bio-bundle-ai',
      bundle: 'arch-scheme',
      manifests: ['bio-plugin-ai', 'bio-plugin-speech'],
    },
    {
      id: '@building-in-one/bio-bundle-command',
      bundle: 'arch-scheme',
      manifests: ['bio-plugin-command'],
    },
    {
      id: '@building-in-one/bio-bundle-viewport',
      bundle: 'arch-scheme',
      manifests: ['bio-plugin-viewport'],
    },
    {
      id: '@building-in-one/bio-bundle-arch',
      bundle: 'arch-scheme',
      manifests: ['bio-plugin-cad3d'],
    },
  ])
})

test('arch base：bundle.json 与 src/manifest.ts 同源', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  assert.deepEqual(JSON.parse(text), ARCH_SCHEME_BUNDLE, 'bundle.json 漂移了；应由 manifest.ts 重新生成')
})

test('arch base：bundle.json 也通过同一套清单校验', () => {
  const text = readFileSync(new URL('../bundle.json', import.meta.url), 'utf8')
  assert.deepEqual(validateBioBundle(JSON.parse(text)), [])
})
