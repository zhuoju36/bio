import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  OFFICIAL_BUNDLE_PACKAGE_MAP,
  ensureBundleForProfile,
  parseBundleArgs,
  runBundleCommand,
} from './bundle-commands.ts'

test('parseBundleArgs: parses --bundles-dir and bundle subcommands', () => {
  const help = parseBundleArgs([])
  assert.equal(help.ok, true)
  if (help.ok) assert.equal(help.args.showHelp, true)

  const install = parseBundleArgs(['install', './my-bundle', '--bundles-dir', '/tmp/s', '--json'])
  assert.equal(install.ok, true)
  if (install.ok) {
    assert.equal(install.args.action, 'install')
    assert.equal(install.args.target, './my-bundle')
    assert.equal(install.args.pluginsDir, '/tmp/s')
    assert.equal(install.args.json, true)
  }

  const missing = parseBundleArgs(['install'])
  assert.equal(missing.ok, false)
})

test('runBundleCommand: install local drop-in bundle, list, and remove', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-bundle-'))
  const bundlesDir = join(root, 'bundles')
  const sourceBundleDir = join(root, 'source-bundle')
  try {
    mkdirSync(sourceBundleDir, { recursive: true })
    writeFileSync(join(sourceBundleDir, 'entry.js'), 'export default class {}\n', 'utf8')
    writeFileSync(
      join(sourceBundleDir, 'bundle.json'),
      JSON.stringify({
        schemaVersion: 1,
        kind: 'base',
        id: 'landscape-scheme',
        name: '景观方案',
        version: '0.1.0',
        publisher: { id: 'community' },
        layers: [
          {
            layerId: 'landscape-scheme',
            manifests: [{ id: 'plugin-landscape', entry: './entry.js' }],
          },
        ],
      }),
      'utf8',
    )

    const outLines: string[] = []
    const errLines: string[] = []
    const installCode = await runBundleCommand(['install', sourceBundleDir, '--json'], '0.1.1', {
      pluginsDir: bundlesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(installCode, 0, errLines.join('\n'))
    const installJson = JSON.parse(outLines.join('\n')) as { ok: boolean }
    assert.equal(installJson.ok, true)

    outLines.length = 0
    const listCode = await runBundleCommand(['list', '--json'], '0.1.1', {
      pluginsDir: bundlesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(listCode, 0)
    const listJson = JSON.parse(outLines.join('\n')) as {
      ok: boolean
      plugins: Array<{ manifest: { id: string } }>
    }
    assert.equal(listJson.ok, true)
    assert.equal(listJson.plugins[0]?.manifest.id, 'landscape-scheme')

    outLines.length = 0
    const removeCode = await runBundleCommand(['remove', 'landscape-scheme', '--json'], '0.1.1', {
      pluginsDir: bundlesDir,
      out: (line) => outLines.push(line),
      err: (line) => errLines.push(line),
    })
    assert.equal(removeCode, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensureBundleForProfile: skips download when built-in available or bundle already installed, auto-installs missing official bundle', async () => {
  let installCalls = 0
  const builtin = await ensureBundleForProfile({
    profile: 'modeling',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    canResolveFromServer: () => true,
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
    installPackage: async () => {
      installCalls += 1
      throw new Error('should not install')
    },
  })
  assert.equal(builtin.ok, true)
  if (builtin.ok) assert.equal(builtin.status, 'builtin-available')
  assert.equal(installCalls, 0)

  const disabled = await ensureBundleForProfile({
    profile: 'struct',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    autoInstall: false,
    canResolveFromServer: () => false,
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
  })
  assert.equal(disabled.ok, false)
  if (!disabled.ok) assert.equal(disabled.status, 'install-disabled')

  let capturedTarget = ''
  const logs: string[] = []
  const installed = await ensureBundleForProfile({
    profile: 'struct',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    canResolveFromServer: () => false,
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
    installPackage: async (target, opts) => {
      capturedTarget = target
      opts.onProgress?.('install', `Installing ${target}`)
      return {
        ok: true,
        action: 'install',
        pluginsDir: opts.pluginsDir,
        message: '安装成功',
        warnings: [],
      }
    },
    out: (line) => logs.push(line),
  })
  assert.equal(installed.ok, true)
  if (installed.ok) {
    assert.equal(installed.status, 'auto-installed')
    assert.equal(installed.packageName, '@building-in-one/bio-bundle-struct')
  }
  assert.equal(capturedTarget, '@building-in-one/bio-bundle-struct')
  assert.ok(logs.some((line) => line.includes('@building-in-one/bio-bundle-struct')))

  const unknown = await ensureBundleForProfile({
    profile: 'nonexistent-bundle',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    canResolveFromServer: () => false,
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
  })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) {
    assert.equal(unknown.status, 'unknown-profile')
    assert.match(unknown.message, /\bpv\b/)
  }
})

test('B3-M25: OFFICIAL_BUNDLE_PACKAGE_MAP and ensureBundleForProfile support pv bundle', async () => {
  assert.deepEqual(OFFICIAL_BUNDLE_PACKAGE_MAP['pv'], {
    packageName: '@building-in-one/bio-bundle-pv',
    probePluginEntry: '@building-in-one/bio-plugin-pv-layout',
  })

  const probed: string[] = []
  const builtin = await ensureBundleForProfile({
    profile: 'pv',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    canResolveFromServer: (specifier) => {
      probed.push(specifier)
      return true
    },
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
  })
  assert.equal(builtin.ok, true)
  if (builtin.ok) assert.equal(builtin.status, 'builtin-available')
  assert.deepEqual(probed, ['@building-in-one/bio-plugin-pv-layout'])

  let installedTarget = ''
  const autoInstalled = await ensureBundleForProfile({
    profile: 'pv',
    serverRoot: '/tmp/server',
    bundlesDir: '/tmp/bundles',
    canResolveFromServer: () => false,
    scanBundles: () => ({ pluginsDir: '/tmp/bundles', exists: false, plugins: [], errors: [] }),
    installPackage: async (target, opts) => {
      installedTarget = target
      return {
        ok: true,
        action: 'install',
        pluginsDir: opts.pluginsDir,
        message: '安装成功',
        warnings: [],
      }
    },
    out: () => {},
  })
  assert.equal(autoInstalled.ok, true)
  if (autoInstalled.ok) {
    assert.equal(autoInstalled.status, 'auto-installed')
    assert.equal(autoInstalled.packageName, '@building-in-one/bio-bundle-pv')
  }
  assert.equal(installedTarget, '@building-in-one/bio-bundle-pv')
})
