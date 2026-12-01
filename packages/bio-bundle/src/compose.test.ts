/**
 * 组合规则测试：**每一类拒绝都必须有可读诊断，每一类合并都必须进 lock**。
 *
 * 这些用例故意把"官方/第三方"成对地跑同一组输入——如果哪天有人给
 * `publisher.official` 加了隐式特权，这里会直接红。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PluginManifest, ProfileLayer } from '@building-in-one/bio-core'

import type {
  BioBundleExtends,
  BioBundleKind,
  BioBundleManifest,
  BioBundlePublisher,
} from './types.ts'
import { composeBundles } from './compose.ts'

const AI_LAYER_ID = '@building-in-one/bio-bundle-ai'
const CAD_LAYER_ID = '@building-in-one/bio-bundle-arch'
const OFFICE_LAYER_ID = '@building-in-one/bio-bundle-office'

function plugin(id: string, extra: Partial<PluginManifest> = {}): PluginManifest {
  return { id, entry: `@building-in-one/${id}`, ...extra }
}

function layer(bundle: string, manifests: readonly PluginManifest[]): ProfileLayer {
  return { bundle, manifests }
}

interface BaseOptions {
  readonly id?: string
  readonly version?: string
  readonly kind?: BioBundleKind
  readonly layers?: readonly ProfileLayer[]
  readonly capabilities?: readonly string[]
  readonly permissions?: readonly string[]
  readonly engines?: { readonly bio?: string }
  readonly conflicts?: readonly string[]
  readonly publisher?: BioBundlePublisher
}

function base(options: BaseOptions = {}): BioBundleManifest {
  return {
    schemaVersion: 1,
    kind: options.kind ?? 'base',
    id: options.id ?? 'arch-scheme',
    name: '建筑方案',
    description: '建筑方案三维设计：三维 CAD + AI 助手；不含结构 / CAD2D',
    version: options.version ?? '0.1.0',
    publisher: options.publisher ?? { id: 'bio', official: true, verified: true },
    layers: options.layers ?? [
      layer(AI_LAYER_ID, [
        plugin('bio-plugin-ai', {
          provides: ['ai'],
          capabilities: ['ai.chat'],
          client: './client/index.js',
        }),
      ]),
      layer(CAD_LAYER_ID, [
        plugin('bio-plugin-cad3d', {
          provides: ['cad3d'],
          capabilities: ['cad3d'],
          client: './client/index.js',
        }),
      ]),
    ],
    capabilities: options.capabilities ?? ['cad3d', 'ai.chat'],
    permissions: options.permissions ?? ['ui.ribbon', 'cad.read', 'cad.write', 'ai.tools'],
    engines: options.engines ?? { bio: '>=0.1.0' },
    ...(options.conflicts === undefined ? {} : { conflicts: options.conflicts }),
  }
}

interface AddonOptions {
  readonly id?: string
  readonly version?: string
  readonly kind?: BioBundleKind
  /** `null` = 故意不声明 extends。 */
  readonly extendsTo?: string | BioBundleExtends | null
  readonly order?: number
  readonly layers?: readonly ProfileLayer[]
  readonly capabilities?: readonly string[]
  readonly permissions?: readonly string[]
  readonly overrides?: readonly string[]
  readonly conflicts?: readonly string[]
  readonly publisher?: BioBundlePublisher
}

function addon(options: AddonOptions = {}): BioBundleManifest {
  const extended = options.extendsTo === undefined ? 'arch-scheme' : options.extendsTo
  return {
    schemaVersion: 1,
    kind: options.kind ?? 'addon',
    id: options.id ?? 'office-addon',
    name: '办公 addon',
    version: options.version ?? '0.2.0',
    publisher: options.publisher ?? { id: 'acme' },
    ...(extended === null ? {} : { extends: extended }),
    layers: options.layers ?? [layer(OFFICE_LAYER_ID, [plugin('bio-plugin-office')])],
    capabilities: options.capabilities ?? ['office.layout'],
    ...(options.permissions === undefined ? {} : { permissions: options.permissions }),
    ...(options.overrides === undefined ? {} : { overrides: options.overrides }),
    ...(options.conflicts === undefined ? {} : { conflicts: options.conflicts }),
    ...(options.order === undefined ? {} : { order: options.order }),
  }
}

function codesOf(composition: ReturnType<typeof composeBundles>): string[] {
  return composition.diagnostics.map((diagnostic) => diagnostic.code)
}

test('compose：base 单独装配出 profile，applied / lock 记录完整', () => {
  const bundle = base()
  const composition = composeBundles({ base: bundle })

  assert.equal(composition.ok, true)
  assert.deepEqual(composition.diagnostics, [])
  assert.deepEqual(composition.applied, ['arch-scheme'])
  assert.deepEqual(composition.profile, {
    id: bundle.id,
    name: bundle.name,
    description: bundle.description,
    layers: bundle.layers,
  })
  assert.equal(composition.lock?.schemaVersion, 1)
  assert.equal(composition.lock?.profileId, 'arch-scheme')
  assert.deepEqual(composition.lock?.bundles, [
    { id: 'arch-scheme', version: '0.1.0', publisherId: 'bio', kind: 'base' },
  ])
  assert.deepEqual(composition.lock?.layers, [
    { id: AI_LAYER_ID, bundle: 'arch-scheme', manifests: ['bio-plugin-ai'] },
    { id: CAD_LAYER_ID, bundle: 'arch-scheme', manifests: ['bio-plugin-cad3d'] },
  ])
  assert.deepEqual(composition.lock?.capabilities, ['ai.chat', 'cad3d'])
  assert.equal(composition.lock?.generatedAt, undefined, 'lock 不写时间戳，保证确定性')
})

test('compose：第三方 addon 的 layer 与 capability 合并进结果', () => {
  const composition = composeBundles({ base: base(), addons: [addon()] })

  assert.equal(composition.ok, true)
  assert.deepEqual(
    composition.profile?.layers.map((entry) => entry.bundle),
    [AI_LAYER_ID, CAD_LAYER_ID, OFFICE_LAYER_ID],
    'addon 的层追加在 base 层之后',
  )
  assert.deepEqual(composition.profile?.layers[2]?.manifests.map((entry) => entry.id), [
    'bio-plugin-office',
  ])
  assert.deepEqual(composition.lock?.capabilities, ['ai.chat', 'cad3d', 'office.layout'])
  assert.deepEqual(composition.applied, ['arch-scheme', 'office-addon'])
  assert.deepEqual(composition.lock?.bundles[1], {
    id: 'office-addon',
    version: '0.2.0',
    publisherId: 'acme',
    kind: 'addon',
  })
  assert.deepEqual(composition.lock?.layers[2], {
    id: OFFICE_LAYER_ID,
    bundle: 'office-addon',
    manifests: ['bio-plugin-office'],
  })
})

test('compose：addon 按 order 升序叠加，未声明时按输入顺序', () => {
  const late = addon({
    id: 'late-addon',
    order: 20,
    layers: [layer('@building-in-one/bio-bundle-late', [plugin('bio-plugin-late')])],
  })
  const early = addon({
    id: 'early-addon',
    order: -5,
    layers: [layer('@building-in-one/bio-bundle-early', [plugin('bio-plugin-early')])],
  })

  const ordered = composeBundles({ base: base(), addons: [late, early] })
  assert.deepEqual(ordered.applied, ['arch-scheme', 'early-addon', 'late-addon'])
  assert.deepEqual(
    ordered.profile?.layers.map((entry) => entry.bundle),
    [AI_LAYER_ID, CAD_LAYER_ID, '@building-in-one/bio-bundle-early', '@building-in-one/bio-bundle-late'],
  )

  const implicitA = addon({
    id: 'a-addon',
    layers: [layer('@building-in-one/bio-bundle-a', [plugin('bio-plugin-a')])],
  })
  const implicitB = addon({
    id: 'b-addon',
    layers: [layer('@building-in-one/bio-bundle-b', [plugin('bio-plugin-b')])],
  })
  const inputOrder = composeBundles({ base: base(), addons: [implicitB, implicitA] })
  assert.deepEqual(inputOrder.applied, ['arch-scheme', 'b-addon', 'a-addon'])
})

test('compose：publisher.official / verified 不改变组合结果', () => {
  const withOfficial = composeBundles({
    base: base(),
    addons: [addon({ publisher: { id: 'acme', official: true, verified: true } })],
  })
  const withoutOfficial = composeBundles({
    base: base(),
    addons: [addon({ publisher: { id: 'acme', official: false } })],
  })

  assert.deepEqual(withOfficial.profile, withoutOfficial.profile)
  assert.deepEqual(withOfficial.lock, withoutOfficial.lock)
  assert.deepEqual(withOfficial.applied, withoutOfficial.applied)
})

test('compose：官方 addon 与第三方 addon 走完全相同规则', () => {
  const officialAddon = addon({ publisher: { id: 'bio', official: true, verified: true } })
  const thirdPartyAddon = addon({ publisher: { id: 'acme', official: false } })

  const official = composeBundles({ base: base(), addons: [officialAddon] })
  const thirdParty = composeBundles({ base: base(), addons: [thirdPartyAddon] })

  assert.deepEqual(official.profile, thirdParty.profile, '装配结果不能因 publisher 不同而不同')
  assert.deepEqual(official.lock?.layers, thirdParty.lock?.layers)
  assert.deepEqual(official.lock?.capabilities, thirdParty.lock?.capabilities)
  assert.equal(official.lock?.bundles[1]?.publisherId, 'bio')
  assert.equal(thirdParty.lock?.bundles[1]?.publisherId, 'acme')
})

test('compose：官方 publisher 不自动授予覆盖权限', () => {
  const composition = composeBundles({
    base: base(),
    addons: [
      addon({
        publisher: { id: 'bio', official: true, verified: true },
        layers: [layer(AI_LAYER_ID, [plugin('bio-plugin-ai-plus')])],
        overrides: [AI_LAYER_ID],
      }),
    ],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('override.permission'))
})

test('compose：重复 layer id 拒绝（未声明 overrides）', () => {
  const composition = composeBundles({
    base: base(),
    addons: [addon({ layers: [layer(AI_LAYER_ID, [plugin('bio-plugin-other')])] })],
  })

  assert.equal(composition.ok, false)
  assert.equal(composition.profile, null)
  assert.deepEqual(composition.applied, [])
  assert.ok(codesOf(composition).includes('layer.duplicate'))
})

test('compose：两个 addon 之间的 layer id 重复也拒绝', () => {
  const first = addon({
    id: 'first-addon',
    layers: [layer('@building-in-one/bio-bundle-shared', [plugin('bio-plugin-first')])],
  })
  const second = addon({
    id: 'second-addon',
    layers: [layer('@building-in-one/bio-bundle-shared', [plugin('bio-plugin-second')])],
  })
  const composition = composeBundles({ base: base(), addons: [first, second] })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('layer.duplicate'))
})

test('compose：跨层重复 manifest id 拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [addon({ layers: [layer(OFFICE_LAYER_ID, [plugin('bio-plugin-ai')])] })],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('manifest.duplicate'))
})

test('compose：overrides 缺少 profile.override 权限拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [
      addon({
        layers: [layer(AI_LAYER_ID, [plugin('bio-plugin-ai-plus')])],
        overrides: [AI_LAYER_ID],
        permissions: ['ui.ribbon', 'cad.write'],
      }),
    ],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('override.permission'))
})

test('compose：overrides 指向不存在的 layer 拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [
      addon({
        layers: [layer('@building-in-one/bio-bundle-nope', [plugin('bio-plugin-nope')])],
        overrides: ['@building-in-one/bio-bundle-nope'],
        permissions: ['profile.override'],
      }),
    ],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('override.unknown-layer'))
})

test('compose：声明 overrides 但没有提供同 id layer 拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [
      addon({
        overrides: [AI_LAYER_ID],
        permissions: ['profile.override'],
      }),
    ],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('override.layer-missing'))
})

test('compose：有权限的 overrides 原地替换同 id layer，lock 记录替换者', () => {
  const replacing = addon({
    layers: [
      layer(AI_LAYER_ID, [
        plugin('bio-plugin-ai-office', {
          provides: ['ai'],
          capabilities: ['ai.chat'],
          client: './client/index.js',
        }),
      ]),
    ],
    overrides: [AI_LAYER_ID],
    permissions: ['profile.override'],
  })

  const composition = composeBundles({ base: base(), addons: [replacing] })
  assert.equal(composition.ok, true)
  assert.deepEqual(
    composition.profile?.layers.map((entry) => entry.bundle),
    [AI_LAYER_ID, CAD_LAYER_ID],
    '覆盖保持原位置，不追加到末尾',
  )
  assert.deepEqual(composition.profile?.layers[0]?.manifests.map((entry) => entry.id), [
    'bio-plugin-ai-office',
  ])
  assert.deepEqual(composition.lock?.layers, [
    {
      id: AI_LAYER_ID,
      bundle: 'office-addon',
      manifests: ['bio-plugin-ai-office'],
    },
    { id: CAD_LAYER_ID, bundle: 'arch-scheme', manifests: ['bio-plugin-cad3d'] },
  ])
})

test('compose：addon 缺 extends 拒绝', () => {
  const composition = composeBundles({ base: base(), addons: [addon({ extendsTo: null })] })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('bundle.extends-missing'))
})

test('compose：extends 指向别的 base 拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [addon({ extendsTo: 'other-base' })],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('bundle.extends-mismatch'))
})

test('compose：extends 版本区间不满足拒绝，满足则通过', () => {
  const incompatible = composeBundles({
    base: base(),
    addons: [addon({ extendsTo: { bundle: 'arch-scheme', range: '>=0.2.0' } })],
  })
  assert.equal(incompatible.ok, false)
  assert.ok(codesOf(incompatible).includes('bundle.extends-range'))

  const compatible = composeBundles({
    base: base(),
    addons: [addon({ extendsTo: { bundle: 'arch-scheme', range: '^0.1.0' } })],
  })
  assert.equal(compatible.ok, true)
})

test('compose：base 必须是 base、addon 必须是 addon', () => {
  const addonAsBase = composeBundles({ base: addon() })
  assert.equal(addonAsBase.ok, false)
  assert.ok(codesOf(addonAsBase).includes('bundle.base-kind'))

  const baseAsAddon = composeBundles({ base: base(), addons: [base()] })
  assert.equal(baseAsAddon.ok, false)
  assert.ok(codesOf(baseAsAddon).includes('bundle.addon-kind'))
})

test('compose：bundle id 重复拒绝', () => {
  const composition = composeBundles({
    base: base(),
    addons: [
      addon({ id: 'same-addon' }),
      addon({ id: 'same-addon', layers: [layer('@building-in-one/bio-bundle-x', [plugin('x')])] }),
    ],
  })

  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('bundle.duplicate-id'))
})

test('compose：engines.bio 不满足拒绝，未提供 bioVersion 时不校验', () => {
  const incompatible = composeBundles({
    base: base({ engines: { bio: '>=0.2.0' } }),
    bioVersion: '0.1.0',
  })
  assert.equal(incompatible.ok, false)
  assert.ok(codesOf(incompatible).includes('engine.incompatible'))

  const compatible = composeBundles({
    base: base({ engines: { bio: '>=0.1.0' } }),
    bioVersion: '0.3.7',
  })
  assert.equal(compatible.ok, true)

  const unchecked = composeBundles({ base: base({ engines: { bio: '>=9.0.0' } }) })
  assert.equal(unchecked.ok, true, '没有 bioVersion 就没有可判定的宿主版本，不阻塞组合')
})

test('compose：conflicts 命中拒绝（base 与 addon 任一方声明都算）', () => {
  const addonConflicts = composeBundles({
    base: base(),
    addons: [addon({ conflicts: ['arch-scheme'] })],
  })
  assert.equal(addonConflicts.ok, false)
  assert.ok(codesOf(addonConflicts).includes('bundle.conflict'))

  const baseConflicts = composeBundles({
    base: base({ conflicts: ['office-addon'] }),
    addons: [addon()],
  })
  assert.equal(baseConflicts.ok, false)
  assert.ok(codesOf(baseConflicts).includes('bundle.conflict'))
})

test('compose：非法清单返回诊断而不是抛异常', () => {
  let composition: ReturnType<typeof composeBundles>
  try {
    composition = composeBundles({ base: base({ version: 'v0.1.0' }) })
  } catch (error) {
    assert.fail(`composeBundles 不应抛异常：${String(error)}`)
  }
  assert.equal(composition.ok, false)
  assert.ok(codesOf(composition).includes('bundle.invalid'))
  assert.ok(composition.diagnostics.some((diagnostic) => diagnostic.manifest === 'version'))
})

test('compose：失败时 profile / lock 为 null，applied 为空', () => {
  const composition = composeBundles({
    base: base(),
    addons: [addon({ layers: [layer(AI_LAYER_ID, [plugin('bio-plugin-other')])] })],
  })

  assert.equal(composition.ok, false)
  assert.equal(composition.profile, null)
  assert.equal(composition.lock, null)
  assert.deepEqual(composition.applied, [])
  assert.equal(composition.diagnostics.length > 0, true)
})

test('compose：capabilities 去重且 lock 内排序', () => {
  const composition = composeBundles({
    base: base(),
    addons: [addon({ capabilities: ['office.layout', 'ai.chat'] })],
  })

  assert.deepEqual(composition.lock?.capabilities, ['ai.chat', 'cad3d', 'office.layout'])
})

test('compose：lock 确定性（同一输入逐字节一致；显式 order 下输入顺序无关）', () => {
  const early = addon({
    id: 'early-addon',
    order: 1,
    layers: [layer('@building-in-one/bio-bundle-early', [plugin('bio-plugin-early')])],
  })
  const late = addon({
    id: 'late-addon',
    order: 2,
    layers: [layer('@building-in-one/bio-bundle-late', [plugin('bio-plugin-late')])],
  })

  const first = composeBundles({ base: base(), addons: [early, late] })
  const second = composeBundles({ base: base(), addons: [early, late] })
  const reversed = composeBundles({ base: base(), addons: [late, early] })

  assert.equal(JSON.stringify(first.lock), JSON.stringify(second.lock))
  assert.equal(JSON.stringify(first.lock), JSON.stringify(reversed.lock))
})
