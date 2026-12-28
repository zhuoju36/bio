import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { createHost } from './host.ts'
import { createProfileRuntime, installLoader } from './loader-adapter.ts'
import {
  composeInstalledSuiteProfiles,
  resolveDefaultSuitesDir,
  scanSuiteBundles,
} from './user-suites.ts'

function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

test('resolveDefaultSuitesDir: supports BIO_SUITES_DIR override and platform defaults', () => {
  assert.equal(
    resolveDefaultSuitesDir('linux', { BIO_SUITES_DIR: '/tmp/custom-suites' }, '/home/u'),
    '/tmp/custom-suites',
  )
  assert.equal(resolveDefaultSuitesDir('linux', {}, '/home/u'), '/home/u/.bio/suites')
  assert.equal(
    resolveDefaultSuitesDir('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u'),
    join('C:\\Users\\u\\AppData\\Roaming', 'BiO', 'suites'),
  )
})

test('scanSuiteBundles + composeInstalledSuiteProfiles: loads npm official base + addon into runnable profile', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-suites-test-'))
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

    const baseSuiteDir = join(root, 'node_modules', '@building-in-one', 'bio-suite-custom')
    mkdirSync(baseSuiteDir, { recursive: true })
    writeJson(join(baseSuiteDir, 'package.json'), {
      name: '@building-in-one/bio-suite-custom',
      version: '0.2.0',
      dependencies: { '@building-in-one/plugin-sample': '^0.1.0' },
    })
    writeJson(join(baseSuiteDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'custom-struct',
      name: '自定义结构套件',
      description: '按需安装的独立套件',
      version: '0.2.0',
      publisher: { id: 'bio', official: true, verified: true },
      layers: [
        {
          bundle: '@building-in-one/bio-suite-custom',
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

    const addonSuiteDir = join(root, 'addon-extra')
    mkdirSync(addonSuiteDir, { recursive: true })
    writeFileSync(
      join(addonSuiteDir, 'addon-plugin.js'),
      `export default class AddonPlugin {}\n`,
      'utf8',
    )
    writeJson(join(addonSuiteDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'addon',
      id: 'addon-extra',
      name: '附加工具',
      version: '0.1.0',
      publisher: { id: 'community-dev' },
      extends: { bundle: 'custom-struct', range: '^0.2.0' },
      layers: [
        {
          bundle: 'addon-extra',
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
      name: 'bio-user-suites',
      private: true,
      dependencies: { '@building-in-one/bio-suite-custom': '^0.2.0' },
    })

    const scanned = scanSuiteBundles(root)
    assert.equal(scanned.exists, true)
    assert.equal(scanned.errors.length, 0)
    assert.equal(scanned.suites.length, 2)
    assert.equal(scanned.suites.find((s) => s.bundle.id === 'custom-struct')?.officialVerified, true)

    const composed = composeInstalledSuiteProfiles(scanned.suites, { bioVersion: '0.1.1' })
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

test('scanSuiteBundles + composeInstalledSuiteProfiles: blocks forged official drop-ins and built-in id shadowing', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-suites-guard-'))
  try {
    const forgedDir = join(root, 'forged-official')
    mkdirSync(forgedDir, { recursive: true })
    writeFileSync(join(forgedDir, 'entry.js'), 'export default class {}\n', 'utf8')
    writeJson(join(forgedDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'forged-suite',
      name: 'Forged',
      version: '0.1.0',
      publisher: { id: 'x', official: true },
      layers: [
        {
          bundle: 'forged-suite',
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
          bundle: 'shadow-struct',
          manifests: [{ id: 'p2', entry: './entry.js' }],
        },
      ],
    })

    const scanned = scanSuiteBundles(root)
    assert.equal(scanned.errors.length, 1)
    assert.equal(scanned.errors[0]?.id, 'forged-suite')
    assert.match(scanned.errors[0]!.reason, /@building-in-one\//)
    assert.equal(scanned.suites.length, 1)

    const warnings: string[] = []
    const composed = composeInstalledSuiteProfiles(scanned.suites, {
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

test('scanSuiteBundles: transitive bundle packages pulled in by a suite are not separate suites', () => {
  // 真实事故：bio-suite-arch-scheme 依赖 bio-bundle-arch-scheme（base）与
  // bio-bundle-addon-*（addon）。npm 把这些依赖提升到 suitesDir/node_modules
  // 顶层后，旧扫描把它们和套件一起当成已安装套件，同一 id 被扫两次导致
  // 安装校验报 "外部套件 id 已重复" 并回滚。
  const root = mkdtempSync(join(tmpdir(), 'bio-suites-transitive-'))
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

    const suiteDir = join(root, 'node_modules', '@building-in-one', 'bio-suite-transitive')
    writePackage(
      suiteDir,
      {
        name: '@building-in-one/bio-suite-transitive',
        version: '0.1.0',
        dependencies: {
          '@building-in-one/bio-bundle-transitive': '0.1.0',
          '@building-in-one/bio-bundle-addon-transitive': '0.1.0',
        },
      },
      {
        schemaVersion: 1,
        kind: 'base',
        id: 'transitive-suite',
        name: 'Transitive Suite',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        layers: [
          {
            bundle: '@building-in-one/bio-bundle-transitive',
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
        id: 'transitive-suite',
        name: 'Transitive Suite',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        layers: [
          {
            bundle: '@building-in-one/bio-bundle-transitive',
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
        id: 'transitive-suite-addon',
        name: 'Transitive Suite Addon',
        version: '0.1.0',
        publisher: { id: 'bio', official: true, verified: true },
        extends: { bundle: 'transitive-suite', range: '^0.1.0' },
        layers: [],
        engines: { bio: '>=0.1.0' },
      },
    )
    writeJson(join(root, 'package.json'), {
      name: 'bio-user-suites',
      private: true,
      dependencies: { '@building-in-one/bio-suite-transitive': '0.1.0' },
    })

    const scanned = scanSuiteBundles(root)
    assert.equal(scanned.errors.length, 0, `unexpected scan errors: ${JSON.stringify(scanned.errors)}`)
    assert.deepEqual(
      scanned.suites.map((suite) => suite.bundle.id),
      ['transitive-suite'],
      '只应发现根 package.json 直接依赖的套件，内部 bundle 包不应成为独立套件',
    )
    const composed = composeInstalledSuiteProfiles(scanned.suites, { bioVersion: '0.1.1' })
    assert.equal(composed.warnings.length, 0)
    assert.deepEqual(
      composed.profiles.map((profile) => profile.id),
      ['transitive-suite'],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('composeInstalledSuiteProfiles: addon extends built-in base uses builtInBases and keeps base layers', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-suites-builtin-base-'))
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
          bundle: 'struct-multistory',
          manifests: [{ id: 'bio-plugin-struct-multistory', entry: './addon-plugin.js' }],
        },
      ],
    })
    const scanned = scanSuiteBundles(root)
    assert.equal(scanned.errors.length, 0, JSON.stringify(scanned.errors))
    assert.equal(scanned.suites.length, 1)

    const builtInBase = {
      schemaVersion: 1 as const,
      kind: 'base' as const,
      id: 'struct',
      name: '结构设计（内置）',
      version: '0.1.11',
      publisher: { id: 'bio', official: true, verified: true },
      layers: [
        {
          bundle: '@building-in-one/bio-bundle-struct',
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
    const composed = composeInstalledSuiteProfiles(scanned.suites, {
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
    assert.equal(composed.entries[0]?.baseSuite, undefined)
    assert.equal(composed.entries[0]?.builtInBase?.id, 'struct')
    assert.deepEqual(
      composed.entries[0]?.addons.map((addon) => addon.bundle.id),
      ['struct-multistory'],
    )

    // 未提供内置 base 清单时：addon 暂缓激活（不凭空组合），内置 profile 保持纯净。
    const withoutBases = composeInstalledSuiteProfiles(scanned.suites, {
      builtInProfileIds: new Set(['struct']),
      bioVersion: '0.1.11',
    })
    assert.equal(withoutBases.profiles.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
