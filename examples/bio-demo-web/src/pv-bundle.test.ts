import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { composeInstalledBundleProfiles, scanBundles } from '@building-in-one/bio-host'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(HERE, '../../..')
const BUNDLE_DIR = join(REPO_ROOT, 'packages', 'bio-bundle-pv')

test('pv 基础包可被外部安装目录发现、保留官方来源并独立组合', () => {
  const bundlesDir = mkdtempSync(join(tmpdir(), 'bio-pv-bundle-test-'))
  try {
    const dest = join(bundlesDir, 'node_modules', '@building-in-one', 'bio-bundle-pv')
    cpSync(join(BUNDLE_DIR, 'package.json'), join(dest, 'package.json'))
    cpSync(join(BUNDLE_DIR, 'bundle.json'), join(dest, 'bundle.json'))

    const scan = scanBundles(bundlesDir, { extraPluginRoots: [BUNDLE_DIR] })
    assert.equal(scan.errors.length, 0, JSON.stringify(scan.errors))
    assert.equal(scan.bundles.length, 1)
    assert.equal(scan.bundles[0]?.bundle.id, 'pv')
    assert.equal(scan.bundles[0]?.bundle.kind, 'base')
    assert.equal(scan.bundles[0]?.officialVerified, true)

    const composed = composeInstalledBundleProfiles(scan.bundles, {
      builtInProfileIds: new Set(['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim']),
      bioVersion: '0.1.12',
    })
    assert.equal(composed.warnings.length, 0, composed.warnings.join('；'))
    assert.equal(composed.profiles.length, 1)
    const profile = composed.profiles[0]
    assert.equal(profile?.id, 'pv')
    assert.deepEqual(
      profile?.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
      [
        'bio-plugin-ai',
        'bio-plugin-speech',
        'bio-plugin-command',
        'bio-plugin-viewport',
        'bio-plugin-cad3d',
        'bio-plugin-files',
        'bio-plugin-pv-layout',
        'bio-plugin-pv-study',
      ],
    )
    const manifestIds = new Set(
      profile?.layers.flatMap((layer) => layer.manifests.map((manifest) => manifest.id)),
    )
    for (const excluded of [
      'bio-plugin-struct-workbench',
      'bio-plugin-ifc',
      'bio-plugin-pv-struct',
      'bio-plugin-pv-electrical',
    ]) {
      assert.equal(manifestIds.has(excluded), false, `pv base must not ship ${excluded}`)
    }

    // 卸载安装包后，扫描结果不再包含 pv 基础包，也不会有可运行的外部配置。
    rmSync(dest, { recursive: true, force: true })
    const removed = scanBundles(bundlesDir, { extraPluginRoots: [BUNDLE_DIR] })
    assert.equal(removed.bundles.length, 0)
    const removedCompose = composeInstalledBundleProfiles(removed.bundles, {
      builtInProfileIds: new Set(['cad-only', 'modeling', 'arch-scheme', 'struct', 'bim']),
      bioVersion: '0.1.12',
    })
    assert.equal(removedCompose.profiles.some((profile) => profile.id === 'pv'), false)
  } finally {
    rmSync(bundlesDir, { recursive: true, force: true })
  }
})

test('宿主为共享场地 / 太阳纯库提供浏览器 importmap 与静态目录', () => {
  const html = readFileSync(join(APP_ROOT, 'public', 'index.html'), 'utf8')
  assert.match(
    html,
    /"@building-in-one\/bio-site-context":\s*"\/vendor\/bio-site-context\/index\.js"/u,
  )
  assert.match(html, /"@building-in-one\/bio-solar":\s*"\/vendor\/bio-solar\/index\.js"/u)
  const server = readFileSync(join(APP_ROOT, 'server.ts'), 'utf8')
  assert.match(server, /pathname\.startsWith\('\/vendor\/bio-site-context\/'\)/u)
  assert.match(server, /pathname\.startsWith\('\/vendor\/bio-solar\/'\)/u)
  const serverPkg = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  assert.ok(serverPkg.dependencies?.['@building-in-one/bio-site-context'])
  assert.ok(serverPkg.dependencies?.['@building-in-one/bio-solar'])
})
