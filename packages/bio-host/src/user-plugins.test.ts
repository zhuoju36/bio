import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { BioProfile } from '@building-in-one/bio-core'

import { createHost } from './host.ts'
import { createProfileRuntime, installLoader } from './loader-adapter.ts'
import { orderManifests, resolvePluginClient } from './manifest.ts'
import {
  mergeUserPluginsIntoProfile,
  resolveDefaultPluginsDir,
  scanUserPlugins,
} from './user-plugins.ts'

test('resolveDefaultPluginsDir: supports env override and OS defaults', () => {
  // 实现用 resolve()/join() 规范化：断言也走同样构造，Windows 上不会因为
  // 盘符/分隔符不同而误报（这里验证的是“优先级与默认位置”，不是主机路径形状）。
  assert.equal(
    resolveDefaultPluginsDir('linux', { BIO_PLUGINS_DIR: ' /tmp/custom-bio-plugins ' }, '/home/alice'),
    resolve('/tmp/custom-bio-plugins'),
  )
  assert.equal(
    resolveDefaultPluginsDir('linux', {}, '/home/alice'),
    join('/home/alice', '.bio', 'plugins'),
  )
  assert.equal(
    resolveDefaultPluginsDir('darwin', {}, '/Users/alice'),
    join('/Users/alice', '.bio', 'plugins'),
  )
  assert.equal(
    resolveDefaultPluginsDir('win32', { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' }, 'C:\\Users\\Alice'),
    join('C:\\Users\\Alice\\AppData\\Roaming', 'BiO', 'plugins'),
  )
})

test('scanUserPlugins: nonexistent dir returns empty without error', () => {
  const dir = join(tmpdir(), `bio-nonexistent-plugins-${Date.now()}`)
  const result = scanUserPlugins(dir)
  assert.equal(result.exists, false)
  assert.deepEqual(result.plugins, [])
  assert.deepEqual(result.errors, [])
})

test('scanUserPlugins: discovers drop-in and node_modules plugins, isolates malformed and escaping entries', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-user-plugins-'))
  try {
    // 1. npm installed package with package.json#bioPlugin
    const npmPkgDir = join(root, 'node_modules', '@acme', 'bio-plugin-beam')
    mkdirSync(join(npmPkgDir, 'dist', 'client'), { recursive: true })
    writeFileSync(
      join(npmPkgDir, 'dist', 'index.js'),
      'export default function apply() {}\n',
      'utf8',
    )
    writeFileSync(
      join(npmPkgDir, 'dist', 'client', 'index.js'),
      'export function activate() {}\n',
      'utf8',
    )
    writeFileSync(
      join(npmPkgDir, 'package.json'),
      JSON.stringify({
        name: '@acme/bio-plugin-beam',
        version: '1.2.3',
        description: 'Custom beam checks',
        type: 'module',
        exports: { '.': './dist/index.js' },
        bioPlugin: {
          id: 'acme-beam',
          name: 'Beam Check',
          client: './dist/client/index.js',
          sdkRange: '^0.1.0',
        },
      }),
      'utf8',
    )
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'bio-user-plugins',
        private: true,
        dependencies: { '@acme/bio-plugin-beam': '^1.2.3' },
      }),
      'utf8',
    )

    // Non-plugin transitive dependency should be silently ignored
    const transitiveDir = join(root, 'node_modules', 'some-utility')
    mkdirSync(transitiveDir, { recursive: true })
    writeFileSync(
      join(transitiveDir, 'package.json'),
      JSON.stringify({ name: 'some-utility', version: '1.0.0' }),
      'utf8',
    )

    // 2. Drop-in folder with bio.plugin.json (no package.json)
    const dropinDir = join(root, 'my-dropin')
    mkdirSync(join(dropinDir, 'web'), { recursive: true })
    writeFileSync(join(dropinDir, 'index.js'), 'export default function apply() {}\n', 'utf8')
    writeFileSync(join(dropinDir, 'web', 'panel.js'), 'export const panel = true\n', 'utf8')
    writeFileSync(
      join(dropinDir, 'bio.plugin.json'),
      JSON.stringify({
        id: 'my-dropin',
        name: 'My Drop-In',
        entry: './index.js',
        client: './web/panel.js',
      }),
      'utf8',
    )

    // 3. Path traversal entry should be isolated into errors
    const evilDir = join(root, 'evil-escape')
    mkdirSync(evilDir, { recursive: true })
    writeFileSync(
      join(evilDir, 'bio.plugin.json'),
      JSON.stringify({
        id: 'evil-escape',
        entry: '../../outside.js',
      }),
      'utf8',
    )

    // 4. Incompatible sdkRange should be isolated into errors
    const incompatibleDir = join(root, 'future-plugin')
    mkdirSync(incompatibleDir, { recursive: true })
    writeFileSync(join(incompatibleDir, 'index.js'), 'export default function apply() {}\n', 'utf8')
    writeFileSync(
      join(incompatibleDir, 'bio.plugin.json'),
      JSON.stringify({
        id: 'future-plugin',
        entry: './index.js',
        sdkRange: '^99.0.0',
      }),
      'utf8',
    )

    const scan = scanUserPlugins(root)
    assert.equal(scan.exists, true)
    assert.deepEqual(
      scan.plugins.map((p) => p.manifest.id),
      ['acme-beam', 'my-dropin'],
    )
    assert.equal(scan.plugins[0]!.source, 'user-package')
    assert.equal(scan.plugins[0]!.version, '1.2.3')
    assert.equal(scan.plugins[0]!.manifest.trustLevel, 'community')
    assert.equal(scan.plugins[1]!.source, 'user-dropin')

    // resolvePluginClient works for both npm package and bio.plugin.json drop-in
    // resolvePluginClient 对客户端入口做 realpathSync（防软链逃逸），所以期望值
    // 也要过 realpath：macOS 的 os.tmpdir() 在 /var 下，而 /var → /private/var。
    assert.equal(
      resolvePluginClient(scan.plugins[0]!.manifest, '/unrelated/app/root'),
      join(realpathSync(npmPkgDir), 'dist', 'client', 'index.js'),
    )
    assert.equal(
      resolvePluginClient(scan.plugins[1]!.manifest, '/unrelated/app/root'),
      join(realpathSync(dropinDir), 'web', 'panel.js'),
    )

    assert.equal(scan.errors.length, 2)
    assert.ok(scan.errors.some((e) => e.id === 'evil-escape'))
    assert.ok(scan.errors.some((e) => e.id === 'future-plugin'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanUserPlugins: symlinked entry pointing outside plugin root is rejected', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-symlink-test-'))
  const outsideFile = join(root, 'secret.js')
  const pluginsDir = join(root, 'plugins')
  const pluginDir = join(pluginsDir, 'bad-link')
  mkdirSync(pluginDir, { recursive: true })
  writeFileSync(outsideFile, 'export default function() {}\n', 'utf8')
  symlinkSync(outsideFile, join(pluginDir, 'index.js'))
  writeFileSync(
    join(pluginDir, 'bio.plugin.json'),
    JSON.stringify({ id: 'bad-link', entry: './index.js' }),
    'utf8',
  )
  try {
    const scan = scanUserPlugins(pluginsDir)
    assert.equal(scan.plugins.length, 0)
    assert.equal(scan.errors.length, 1)
    assert.match(scan.errors[0]!.reason, /越界/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mergeUserPluginsIntoProfile + createProfileRuntime: loads external plugin alongside built-in without shadowing', async () => {
  const pluginsDir = mkdtempSync(join(tmpdir(), 'bio-runtime-user-plugin-'))
  try {
    const pluginDir = join(pluginsDir, 'ext-greet')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(
      join(pluginDir, 'index.js'),
      `export const name = 'ext-greet'
export const inject = ['bio']
export function apply(ctx) {
  const dispose = ctx.bio.tools.register({
    name: 'ext.greet',
    description: 'External greet tool',
    parameters: {},
    execution: 'server',
    impact: 'reversible',
    execute: (args) => ({ greeting: 'hi ' + String(args?.name ?? 'BiO') }),
  })
  ctx.effect(() => dispose)
}
`,
      'utf8',
    )
    writeFileSync(
      join(pluginDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'ext-greet', name: 'Ext Greet', entry: './index.js' }),
      'utf8',
    )

    // Duplicate of built-in id "fixture" must be skipped with warning
    const dupDir = join(pluginsDir, 'fixture')
    mkdirSync(dupDir, { recursive: true })
    writeFileSync(join(dupDir, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      join(dupDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'fixture', entry: './index.js' }),
      'utf8',
    )

    const scan = scanUserPlugins(pluginsDir)
    const baseProfile: BioProfile = {
      id: 'test-profile',
      name: 'Test',
      layers: [
        {
          layerId: 'base',
          manifests: [{ id: 'fixture', entry: './fixtures/plugin.ts' }],
        },
      ],
    }

    const merged = mergeUserPluginsIntoProfile(baseProfile, scan.plugins)
    assert.deepEqual(merged.addedIds, ['ext-greet'])
    assert.equal(merged.warnings.length, 1)

    const host = createHost()
    await host.start()
    installLoader(host, { root: import.meta.dirname })
    await new Promise((resolve) => setTimeout(resolve, 100))
    const runtime = createProfileRuntime(host, { root: import.meta.dirname })

    const report = await runtime.apply(merged.profile)
    assert.equal(report.failed.length, 0, `unexpected failures: ${JSON.stringify(report.failed)}`)
    assert.deepEqual(
      report.applied.map((a) => a.pluginId),
      ['fixture', 'ext-greet'],
    )
    const registered = host.bio.tools.get('ext.greet')
    assert.ok(registered, 'external plugin tool should be registered on ctx.bio.tools')
    assert.deepEqual(await registered.execute({ name: 'BiO' }, {} as never), { greeting: 'hi BiO' })

    await runtime.dispose()
    assert.equal(host.bio.tools.get('ext.greet'), undefined)
    await host.stop()
  } finally {
    rmSync(pluginsDir, { recursive: true, force: true })
  }
})

test('scanUserPlugins: rejects trustLevel=official, ".." in id, and directories used as files', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-scan-guards-'))
  try {
    // 1. Self-declared trustLevel: "official" must be rejected
    const officialDir = join(root, 'fake-official')
    mkdirSync(officialDir, { recursive: true })
    writeFileSync(join(officialDir, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      join(officialDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'fake-official', entry: './index.js', trustLevel: 'official' }),
      'utf8',
    )

    // 2. Plugin id containing ".." must be rejected
    const dotDotDir = join(root, 'dotdot-id')
    mkdirSync(dotDotDir, { recursive: true })
    writeFileSync(join(dotDotDir, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      join(dotDotDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'bad..plugin', entry: './index.js' }),
      'utf8',
    )

    // 3. Entry pointing to a directory instead of a file must be rejected (.isFile() check)
    const dirEntryDir = join(root, 'dir-as-entry')
    mkdirSync(join(dirEntryDir, 'index.js'), { recursive: true })
    writeFileSync(
      join(dirEntryDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'dir-entry', entry: './index.js' }),
      'utf8',
    )

    // 4. Client pointing to a directory instead of a file must be rejected (.isFile() check)
    const dirClientDir = join(root, 'dir-as-client')
    mkdirSync(join(dirClientDir, 'client'), { recursive: true })
    writeFileSync(join(dirClientDir, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      join(dirClientDir, 'bio.plugin.json'),
      JSON.stringify({ id: 'dir-client', entry: './index.js', client: './client' }),
      'utf8',
    )

    const scan = scanUserPlugins(root)
    assert.equal(scan.plugins.length, 0)
    assert.equal(scan.errors.length, 4)
    const officialErr = scan.errors.find((e) => e.id === 'fake-official')
    assert.ok(officialErr && /official/.test(officialErr.reason))
    const dotDotErr = scan.errors.find((e) => e.id === 'bad..plugin')
    assert.ok(dotDotErr && /\.\./.test(dotDotErr.reason))
    const dirEntryErr = scan.errors.find((e) => e.id === 'dir-entry')
    assert.ok(dirEntryErr)
    const dirClientErr = scan.errors.find((e) => e.id === 'dir-client')
    assert.ok(dirClientErr)

    // 5. package.json#dependencies escaping keys (.., \, /) must not escape node_modules
    const outsideEscapePkg = join(root, 'outside-dep')
    mkdirSync(outsideEscapePkg, { recursive: true })
    writeFileSync(join(outsideEscapePkg, 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(
      join(outsideEscapePkg, 'package.json'),
      JSON.stringify({ name: 'outside-dep', version: '1.0.0', bioPlugin: { id: 'escaped-dep', entry: './index.js' } }),
      'utf8',
    )
    const depEscapePluginsDir = join(root, 'dep-escape-plugins')
    mkdirSync(join(depEscapePluginsDir, 'node_modules'), { recursive: true })
    writeFileSync(
      join(depEscapePluginsDir, 'package.json'),
      JSON.stringify({
        name: 'user-plugins',
        private: true,
        dependencies: {
          '../../outside-dep': '1.0.0',
          '..\\..\\outside-dep': '1.0.0',
          '/etc/passwd': '1.0.0',
          '.': '1.0.0',
        },
      }),
      'utf8',
    )
    const depEscapeScan = scanUserPlugins(depEscapePluginsDir)
    assert.equal(depEscapeScan.plugins.length, 0)
    assert.equal(depEscapeScan.errors.length, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolvePluginClient: skips bare {"type":"module"} marker package.json and finds real package root', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-client-marker-'))
  try {
    const pkgDir = join(root, 'node_modules', '@acme', 'marker-plugin')
    mkdirSync(join(pkgDir, 'dist', 'client'), { recursive: true })
    writeFileSync(join(pkgDir, 'dist', 'index.js'), 'export default function () {}\n', 'utf8')
    writeFileSync(join(pkgDir, 'dist', 'package.json'), JSON.stringify({ type: 'module' }), 'utf8')
    writeFileSync(join(pkgDir, 'dist', 'client', 'index.js'), 'export const x = 1\n', 'utf8')
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@acme/marker-plugin',
        version: '1.0.0',
        exports: { '.': './dist/index.js' },
        bioPlugin: {
          id: 'marker-plugin',
          client: './dist/client/index.js',
        },
      }),
      'utf8',
    )

    const scan = scanUserPlugins(root)
    assert.equal(scan.plugins.length, 1)
    assert.equal(
      resolvePluginClient(scan.plugins[0]!.manifest, '/unrelated/app/root'),
      join(realpathSync(pkgDir), 'dist', 'client', 'index.js'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('scanUserPlugins: a plugin pulled in as a transitive dependency is not auto-enabled separately', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-plugin-transitive-'))
  try {
    const writePlugin = (name: string, deps: Record<string, string> = {}) => {
      const dir = join(root, 'node_modules', '@acme', name)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'index.js'), 'export default function apply() {}\n', 'utf8')
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: `@acme/${name}`,
          version: '1.0.0',
          type: 'module',
          main: './index.js',
          dependencies: deps,
          bioPlugin: { id: name },
        }),
        'utf8',
      )
    }
    writePlugin('plugin-host', { '@acme/plugin-helper': '1.0.0' })
    writePlugin('plugin-helper')
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({
        name: 'bio-user-plugins',
        private: true,
        dependencies: { '@acme/plugin-host': '1.0.0' },
      }),
      'utf8',
    )
    const scan = scanUserPlugins(root)
    assert.deepEqual(
      scan.plugins.map((plugin) => plugin.manifest.id),
      ['plugin-host'],
      '只有根 package.json 直接安装的插件才是独立插件',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('mergeUserPluginsIntoProfile: filters unsatisfied requires and dependency cycles without bricking built-in plugins', () => {
  const baseProfile: BioProfile = {
    id: 'test-profile',
    name: 'Test Profile',
    layers: [
      {
        layerId: 'core',
        manifests: [
          { id: 'builtin-a', entry: './a.js' },
          { id: 'builtin-b', entry: './b.js', requires: ['builtin-a'], recommends: ['ext-rec-cycle'] },
        ],
      },
    ],
  }

  const makeDiscovered = (
    id: string,
    extra: { requires?: string[]; recommends?: string[] } = {},
  ) => ({
    manifest: {
      id,
      entry: `file:///tmp/${id}/index.js`,
      trustLevel: 'community' as const,
      ...extra,
    },
    source: 'user-dropin' as const,
    rootDir: `/tmp/${id}`,
  })

  const warnings: string[] = []
  const merged = mergeUserPluginsIntoProfile(
    baseProfile,
    [
      makeDiscovered('ext-missing', { requires: ['does-not-exist'] }),
      makeDiscovered('ext-transitive-missing', { requires: ['ext-missing'] }),
      makeDiscovered('ext-cyc-1', { requires: ['ext-cyc-2'] }),
      makeDiscovered('ext-cyc-2', { requires: ['ext-cyc-1'] }),
      makeDiscovered('ext-dep-on-cyc', { requires: ['ext-cyc-1'] }),
      makeDiscovered('ext-self-cyc', { requires: ['ext-self-cyc'] }),
      // builtIn-b recommends ext-rec-cycle, while ext-rec-cycle requires builtin-b -> cycle!
      makeDiscovered('ext-rec-cycle', { requires: ['builtin-b'] }),
      // Valid external plugins (one standalone, one depending on built-in + standalone)
      makeDiscovered('ext-good-1'),
      makeDiscovered('ext-good-2', { requires: ['builtin-b', 'ext-good-1'] }),
    ],
    { warn: (msg) => warnings.push(msg) },
  )

  assert.deepEqual(merged.addedIds, ['ext-good-1', 'ext-good-2'])
  assert.equal(warnings.length, 7)

  const allManifests = merged.profile.layers.flatMap((layer) => layer.manifests)
  const ordered = orderManifests(allManifests)
  assert.equal(ordered.error, undefined, `orderManifests should succeed: ${ordered.error}`)
  assert.deepEqual(
    ordered.ordered.map((m) => m.id),
    ['builtin-a', 'builtin-b', 'ext-good-1', 'ext-good-2'],
  )
})
