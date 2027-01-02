import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { composeInstalledBundleProfiles, scanBundles } from '@building-in-one/bio-host'
import { ARCH_SCHEME_BUNDLE, createArchSchemeBaseProfile } from '@building-in-one/bio-bundle-arch-scheme'
import { composeBundles } from '@building-in-one/bio-bundle'
import { createBimBaseProfile } from '@building-in-one/bio-bundle-bim'
import { createCadBaseProfile } from '@building-in-one/bio-bundle-cad'
import { createModelingBaseProfile } from '@building-in-one/bio-bundle-modeling'
import { createStructBaseProfile } from '@building-in-one/bio-bundle-struct'

import {
  ARCH_SCHEME_PROFILE,
  BIM_PROFILE,
  CAD_ONLY_PROFILE,
  MODELING_PROFILE,
  STRUCT_PROFILE,
} from './profiles.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(HERE, '../../..')

test('Base Bundle packages match built-in PROFILES ids, layer orders, and manifest ids', () => {
  const pairs = [
    [createCadBaseProfile(), CAD_ONLY_PROFILE],
    [createModelingBaseProfile(), MODELING_PROFILE],
    [createStructBaseProfile(), STRUCT_PROFILE],
    [createBimBaseProfile(), BIM_PROFILE],
  ] as const

  for (const [bundleProfile, builtin] of pairs) {
    assert.equal(bundleProfile.id, builtin.id)
    assert.equal(bundleProfile.name, builtin.name)
    assert.deepEqual(
      bundleProfile.layers.flatMap((l) => l.manifests.map((m) => m.id)),
      builtin.layers.flatMap((l) => l.manifests.map((m) => m.id)),
      `bundle ${bundleProfile.id} ordered manifest ids must match built-in profile`,
    )
  }

  // arch-scheme 内置 Profile 额外预装四个官方 Addon；外部 Base Bundle 本身
  // 只含 AI → 命令 → 视口 → 三维 CAD，Addon 由安装与 extends 机制单独叠加。
  assert.deepEqual(
    createArchSchemeBaseProfile(),
    composeBundles({ base: ARCH_SCHEME_BUNDLE }).profile,
  )
  assert.equal(createArchSchemeBaseProfile().id, ARCH_SCHEME_PROFILE.id)
})

test('scanBundles + composeInstalledBundleProfiles: discovers all 5 official bio-bundle-* npm packages', () => {
  const bundlesDir = mkdtempSync(join(tmpdir(), 'bio-all-bundles-'))
  try {
    const bundleDirs = [
      'bio-bundle-cad',
      'bio-bundle-modeling',
      'bio-bundle-arch-scheme',
      'bio-bundle-struct',
      'bio-bundle-bim',
    ]
    const deps: Record<string, string> = {}
    for (const dirName of bundleDirs) {
      const srcDir = join(REPO_ROOT, 'packages', dirName)
      const destDir = join(bundlesDir, 'node_modules', '@building-in-one', dirName)
      mkdirSync(dirname(destDir), { recursive: true })
      cpSync(join(srcDir, 'package.json'), join(destDir, 'package.json'))
      cpSync(join(srcDir, 'bundle.json'), join(destDir, 'bundle.json'))
      deps[`@building-in-one/${dirName}`] = '0.1.1'
    }
    writeFileSync(
      join(bundlesDir, 'package.json'),
      JSON.stringify({ name: 'bio-user-bundles', private: true, dependencies: deps }, null, 2),
      'utf8',
    )

    const scan = scanBundles(bundlesDir, { extraPluginRoots: [APP_ROOT] })
    assert.equal(scan.errors.length, 0, `unexpected scan errors: ${JSON.stringify(scan.errors)}`)
    assert.equal(scan.bundles.length, 5)
    for (const bundle of scan.bundles) {
      assert.equal(bundle.officialVerified, true, `${bundle.bundle.id} should be officialVerified`)
    }

    const composed = composeInstalledBundleProfiles(scan.bundles, { bioVersion: '0.1.1' })
    assert.equal(composed.warnings.length, 0, `warnings: ${composed.warnings.join('; ')}`)
    assert.equal(composed.profiles.length, 5)
  } finally {
    rmSync(bundlesDir, { recursive: true, force: true })
  }
})

test('official struct bundle declares native femrs sidecar optionalDependencies and optional WASM peer (ADR-0080)', () => {
  const pkg = JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages', 'bio-bundle-struct', 'package.json'), 'utf8'),
  ) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
    peerDependenciesMeta?: Record<string, { optional?: boolean }>
  }
  assert.equal(
    pkg.dependencies?.['@building-in-one/fem-wasm'],
    undefined,
    'struct bundle must not force-install @building-in-one/fem-wasm in dependencies',
  )
  for (const nativePkg of [
    '@building-in-one/fem-native-linux-x64',
    '@building-in-one/fem-native-win32-x64',
    '@building-in-one/fem-native-darwin-arm64',
  ]) {
    assert.ok(
      pkg.optionalDependencies?.[nativePkg],
      `struct bundle must declare ${nativePkg} in optionalDependencies`,
    )
  }
  assert.ok(
    pkg.peerDependencies?.['@building-in-one/fem-wasm'],
    'struct bundle must declare @building-in-one/fem-wasm as optional peerDependency',
  )
  assert.equal(
    pkg.peerDependenciesMeta?.['@building-in-one/fem-wasm']?.optional,
    true,
    '@building-in-one/fem-wasm peerDependency must be marked optional',
  )
})

test('official cad / struct bundles carry the draft-wasm kernel they use', () => {
  for (const bundle of ['bio-bundle-cad', 'bio-bundle-struct']) {
    const pkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'packages', bundle, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> }
    assert.ok(
      pkg.dependencies?.['@building-in-one/draft-wasm'],
      `${bundle} must install @building-in-one/draft-wasm`,
    )
  }
})
