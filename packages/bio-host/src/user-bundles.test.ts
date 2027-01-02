import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createHost } from './host.ts'
import { createProfileRuntime, installLoader } from './loader-adapter.ts'
import {
  composeInstalledBundleProfiles,
  resolveDefaultBundlesDir,
  scanBundles,
} from './user-bundles.ts'

function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

test('resolveDefaultBundlesDir: supports BIO_BUNDLES_DIR override and platform defaults', () => {
  assert.equal(
    resolveDefaultBundlesDir('linux', { BIO_BUNDLES_DIR: '/tmp/custom-bundles' }, '/home/u'),
    '/tmp/custom-bundles',
  )
  assert.equal(resolveDefaultBundlesDir('linux', {}, '/home/u'), '/home/u/.bio/bundles')
  assert.equal(
    resolveDefaultBundlesDir('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u'),
    join('C:\\Users\\u\\AppData\\Roaming', 'BiO', 'bundles'),
  )
})

test('scanBundles + composeInstalledBundleProfiles: loads npm official base + addon into runnable profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-bundles-test-'))
  try {
    const pluginPkgDir = join(root, 'node_modules', '@building-in-one', 'plugin-sample')
    mkdirSync(pluginPkgDir, { recursive: true })
    writeJson(join(pluginPkgDir, 'package.json'), {
      name: '@building-in-one/plugin-sample',
      version: '0.1.0',
      type: 'module',
      exports: { '.': './index.js' },
    })
    writeFileSync(
      join(pluginPkgDir, 'index.js'),
      `export default class SamplePlugin { static inject = ['bio']; constructor(ctx) { ctx.bio.tools.register({ name: 'sample.ping', description: 'ping', inputSchema: { type: 'object', properties: {} }, execute: async () => ({ pong: true }) }); } }\n`,
      'utf8',
    )

    const baseBundleDir = join(root, 'node_modules', '@building-in-one', 'bio-bundle-custom')
    mkdirSync(baseBundleDir, { recursive: true })
    writeJson(join(baseBundleDir, 'package.json'), {
      name: '@building-in-one/bio-bundle-custom',
      version: '0.2.0',
      dependencies: { '@building-in-one/plugin-sample': '^0.1.0' },
    })
    writeJson(join(baseBundleDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'custom-struct',
      name: '自定义结构 Bundle',
      description: '按需安装的独立 Bundle',
      version: '0.2.0',
      publisher: { id: 'bio', official: true, verified: true },
      layers: [
        {
          layerId: '@building-in-one/bio-bundle-custom',
          manifests: [
            {
              id: 'plugin-sample',
              entry: '@building-in-one/plugin-sample',
              name: 'Sample',
              trustLevel: 'official',
            },
          ],
        },
      ],
      engines: { bio: '>=0.1.0' },
    })

    const addonBundleDir = join(root, 'addon-extra')
    mkdirSync(addonBundleDir, { recursive: true })
    writeFileSync(
      join(addonBundleDir, 'addon-plugin.js'),
      `export default class AddonPlugin {}\n`,
      'utf8',
    )
    writeJson(join(addonBundleDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'addon',
      id: 'addon-extra',
      name: '附加工具',
      version: '0.1.0',
      publisher: { id: 'community-dev' },
      extends: { bundle: 'custom-struct', range: '^0.2.0' },
      layers: [
        {
          layerId: 'addon-extra',
          manifests: [
            {
              id: 'plugin-addon-extra',
              entry: './addon-plugin.js',
              name: 'Addon Extra',
            },
          ],
        },
      ],
    })

    writeJson(join(root, 'package.json'), {
      name: 'bio-user-bundles',
      private: true,
      dependencies: { '@building-in-one/bio-bundle-custom': '^0.2.0' },
    })

    const scanned = scanBundles(root)
    assert.equal(scanned.exists, true)
    assert.equal(scanned.errors.length, 0)
    assert.equal(scanned.bundles.length, 2)
    assert.equal(scanned.bundles.find((s) => s.bundle.id === 'custom-struct')?.officialVerified, true)

    const composed = composeInstalledBundleProfiles(scanned.bundles, { bioVersion: '0.1.1' })
    assert.equal(composed.warnings.length, 0)
    assert.equal(composed.profiles.length, 1)
    const profile = composed.profiles[0]!
    assert.equal(profile.id, 'custom-struct')
    assert.equal(profile.layers.length, 2)

    const host = createHost()
    await host.start()
    installLoader(host, { root })
    await new Promise((r) => setTimeout(r, 100))
    const runtime = createProfileRuntime(host, { root })
    try {
      const report = await runtime.apply(profile)
      assert.equal(report.failed.length, 0, `unexpected failures: ${JSON.stringify(report.failed)}`)
      assert.deepEqual(
        report.applied.map((a) => a.pluginId),
        ['plugin-sample', 'plugin-addon-extra'],
      )
      assert.ok(host.bio.tools.get('sample.ping'))
    } finally {
      await runtime.dispose()
      await host.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanBundles + composeInstalledBundleProfiles: blocks forged official drop-ins and built-in id shadowing', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-bundles-guard-'))
  try {
    const forgedDir = join(root, 'forged-official')
    mkdirSync(forgedDir, { recursive: true })
    writeFileSync(join(forgedDir, 'entry.js'), 'export default class {}\n', 'utf8')
    writeJson(join(forgedDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'forged-bundle',
      name: 'Forged',
      version: '0.1.0',
      publisher: { id: 'x', official: true },
      layers: [
        {
          layerId: 'base',
          manifests: [{ id: 'p1', entry: './entry.js' }],
        },
      ],
    })

    const conflictDir = join(root, 'shadow-struct')
    mkdirSync(conflictDir, { recursive: true })
    writeFileSync(join(conflictDir, 'entry.js'), 'export default class {}\n', 'utf8')
    writeJson(join(conflictDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'struct',
      name: 'Shadow Struct',
      version: '0.1.0',
      publisher: { id: 'community' },
      layers: [
        {
          layerId: 'base',
          manifests: [{ id: 'p2', entry: './entry.js' }],
        },
      ],
    })

    const scanned = scanBundles(root)
    assert.equal(scanned.errors.length, 1)
    assert.equal(scanned.errors[0]?.id, 'forged-bundle')
    assert.match(scanned.errors[0]!.reason, /@building-in-one\//)
    assert.equal(scanned.bundles.length, 1)

    const warnings: string[] = []
    const composed = composeInstalledBundleProfiles(scanned.bundles, {
      builtInProfileIds: new Set(['struct']),
      warn: (msg) => warnings.push(msg),
    })
    assert.equal(composed.profiles.length, 0)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /冲突/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanBundles: transitive bundle packages pulled in by a bundle are not separate bundles', () => {
  // 真实事故：Base Bundle 会依赖内部 Bundle 与 Addon Bundle。npm 把这些依赖
  // 提升到 bundlesDir/node_modules 顶层后，旧扫描把外层 Bundle 和内部 Bundle
  // 都当成独立安装单元，同一 id 被扫两次导致安装校验报“外部 Bundle id 已重复”。
  const root = mkdtempSync(join(tmpdir(), 'bio-bundles-transitive-'))
  try {
    const writePackage = (
      dir: string,
      packageJson: Record<string, unknown>,
      bundleJson?: Record<string, unknown>,
    ) => {
      mkdirSync(dir, { recursive: true })
      writeJson(join(dir, 'package.json'), packageJson)
      writeFileSync(join(dir, 'plugin.js'), 'export default class BundlePlugin {}\n', 'utf8')
      if (bundleJson !== undefined) writeJson(join(dir, 'bundle.json'), bundleJson)
    }

    const bundleDir = join(root, 'node_modules', '@building-in-one', 'bio-bundle-total')
    writePackage(
      bundleDir,
      {
        name: '@building-in-one/bio-bundle-total',
        version: '0.1.0',
        dependencies: {
          '@building-in-one/bio-bundle-transitive': '0.1.0',
          '@building-in-one/bio-bundle-addon-transitive': '0.1.0',
        },
      },
      {
        schemaVersion: 1,
        kind: 'base',
        id: 'transitive-bundle',
        name: 'Transitive Bundle',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        layers: [
          {
            layerId: 'internal',
            manifests: [{ id: 'plugin-transitive', entry: './plugin.js', trustLevel: 'official' }],
          },
        ],
        engines: { bio: '>=0.1.0' },
      },
    )
    const internalBaseDir = join(root, 'node_modules', '@building-in-one', 'bio-bundle-transitive')
    writePackage(
      internalBaseDir,
      { name: '@building-in-one/bio-bundle-transitive', version: '0.1.0' },
      {
        schemaVersion: 1,
        kind: 'base',
        id: 'transitive-bundle',
        name: 'Transitive Bundle',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        layers: [
          {
            layerId: 'internal',
            manifests: [{ id: 'plugin-transitive', entry: './plugin.js', trustLevel: 'official' }],
          },
        ],
        engines: { bio: '>=0.1.0' },
      },
    )
    const addonDir = join(root, 'node_modules', '@building-in-one', 'bio-bundle-addon-transitive')
    writePackage(
      addonDir,
      { name: '@building-in-one/bio-bundle-addon-transitive', version: '0.1.0' },
      {
        schemaVersion: 1,
        kind: 'addon',
        id: 'transitive-bundle-addon',
        name: 'Transitive Bundle Addon',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        extends: { bundle: 'transitive-bundle', range: '^0.1.0' },
        layers: [],
        engines: { bio: '>=0.1.0' },
      },
    )
    writeJson(join(root, 'package.json'), {
      name: 'bio-user-bundles',
      private: true,
      dependencies: { '@building-in-one/bio-bundle-total': '0.1.0' },
    })

    const scanned = scanBundles(root)
    assert.equal(scanned.errors.length, 0, `unexpected scan errors: ${JSON.stringify(scanned.errors)}`)
    assert.deepEqual(
      scanned.bundles.map((bundle) => bundle.bundle.id),
      ['transitive-bundle'],
      '只应发现根 package.json 直接依赖的 Bundle，内部 bundle 包不应成为独立 Bundle',
    )
    const composed = composeInstalledBundleProfiles(scanned.bundles, { bioVersion: '0.1.1' })
    assert.equal(composed.warnings.length, 0)
    assert.deepEqual(
      composed.profiles.map((profile) => profile.id),
      ['transitive-bundle'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('composeInstalledBundleProfiles: addon extends built-in base uses builtInBases and keeps base layers', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-bundles-builtin-base-'))
  try {
    const addonDir = join(root, 'struct-multistory')
    mkdirSync(addonDir, { recursive: true })
    writeFileSync(join(addonDir, 'addon-plugin.js'), 'export default class AddonPlugin {}\n', 'utf8')
    writeJson(join(addonDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'addon',
      id: 'struct-multistory',
      name: '多高层结构',
      version: '0.1.0',
      publisher: { id: 'community-dev' },
      extends: { bundle: 'struct', range: '^0.1.0' },
      order: 10,
      layers: [
        {
          layerId: 'struct-multistory',
          manifests: [{ id: 'bio-plugin-struct-multistory', entry: './addon-plugin.js' }],
        },
      ],
    })
    const scanned = scanBundles(root)
    assert.equal(scanned.errors.length, 0, JSON.stringify(scanned.errors))
    assert.equal(scanned.bundles.length, 1)

    const builtInBase = {
      schemaVersion: 1 as const,
      kind: 'base' as const,
      id: 'struct',
      name: '结构设计（内置）',
      version: '0.1.11',
      publisher: { id: 'bio', official: true, verified: true },
      layers: [
        {
          layerId: 'struct',
          manifests: [
            {
              id: 'bio-plugin-struct-workbench',
              entry: '@building-in-one/bio-plugin-struct-workbench',
              name: '结构工作台',
              trustLevel: 'official' as const,
            },
          ],
        },
      ],
    }
    const composed = composeInstalledBundleProfiles(scanned.bundles, {
      builtInProfileIds: new Set(['struct']),
      builtInBases: [builtInBase],
      bioVersion: '0.1.11',
    })
    assert.deepEqual(composed.warnings, [])
    assert.equal(composed.profiles.length, 1)
    const profile = composed.profiles[0]
    assert.equal(profile?.id, 'struct')
    assert.deepEqual(
      profile?.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
      ['bio-plugin-struct-workbench', 'bio-plugin-struct-multistory'],
      'addon 必须叠加在内置 base 层之后',
    )
    assert.equal(composed.entries[0]?.baseBundle, undefined)
    assert.equal(composed.entries[0]?.builtInBase?.id, 'struct')
    assert.deepEqual(
      composed.entries[0]?.addons.map((addon) => addon.bundle.id),
      ['struct-multistory'],
    )

    // 未提供内置 base 清单时：addon 暂缓激活（不凭空组合），内置 profile 保持纯净。
    const withoutBases = composeInstalledBundleProfiles(scanned.bundles, {
      builtInProfileIds: new Set(['struct']),
      bioVersion: '0.1.11',
    })
    assert.equal(withoutBases.profiles.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
