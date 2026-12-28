import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { composeInstalledSuiteProfiles, scanSuiteBundles } from '@building-in-one/bio-host'
import { createArchSchemeSuiteProfile } from '@building-in-one/bio-suite-arch-scheme'
import { createBimSuiteProfile } from '@building-in-one/bio-suite-bim'
import { createCadSuiteProfile } from '@building-in-one/bio-suite-cad'
import { createModelingSuiteProfile } from '@building-in-one/bio-suite-modeling'
import { createStructSuiteProfile } from '@building-in-one/bio-suite-struct'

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

test('five bio-suite-* packages match built-in PROFILES ids, layer orders, and manifest ids', () => {
  const pairs = [
    [createCadSuiteProfile(), CAD_ONLY_PROFILE],
    [createModelingSuiteProfile(), MODELING_PROFILE],
    [createArchSchemeSuiteProfile(), ARCH_SCHEME_PROFILE],
    [createStructSuiteProfile(), STRUCT_PROFILE],
    [createBimSuiteProfile(), BIM_PROFILE],
  ] as const

  for (const [suiteProfile, builtin] of pairs) {
    assert.equal(suiteProfile.id, builtin.id)
    assert.equal(suiteProfile.name, builtin.name)
    assert.deepEqual(
      suiteProfile.layers.flatMap((l) => l.manifests.map((m) => m.id)),
      builtin.layers.flatMap((l) => l.manifests.map((m) => m.id)),
      `suite ${suiteProfile.id} ordered manifest ids must match built-in profile`,
    )
  }
})

test('scanSuiteBundles + composeInstalledSuiteProfiles: discovers all 5 official bio-suite-* npm packages', () => {
  const suitesDir = mkdtempSync(join(tmpdir(), 'bio-all-suites-'))
  try {
    const suiteDirs = [
      'bio-suite-cad',
      'bio-suite-modeling',
      'bio-suite-arch-scheme',
      'bio-suite-struct',
      'bio-suite-bim',
    ]
    const deps: Record<string, string> = {}
    for (const dirName of suiteDirs) {
      const srcDir = join(REPO_ROOT, 'packages', dirName)
      const destDir = join(suitesDir, 'node_modules', '@building-in-one', dirName)
      mkdirSync(dirname(destDir), { recursive: true })
      cpSync(join(srcDir, 'package.json'), join(destDir, 'package.json'))
      cpSync(join(srcDir, 'bundle.json'), join(destDir, 'bundle.json'))
      deps[`@building-in-one/${dirName}`] = '0.1.1'
    }
    writeFileSync(
      join(suitesDir, 'package.json'),
      JSON.stringify({ name: 'bio-user-suites', private: true, dependencies: deps }, null, 2),
      'utf8',
    )

    const scan = scanSuiteBundles(suitesDir, { extraPluginRoots: [APP_ROOT] })
    assert.equal(scan.errors.length, 0, `unexpected scan errors: ${JSON.stringify(scan.errors)}`)
    assert.equal(scan.suites.length, 5)
    for (const suite of scan.suites) {
      assert.equal(suite.officialVerified, true, `${suite.bundle.id} should be officialVerified`)
    }

    const composed = composeInstalledSuiteProfiles(scan.suites, { bioVersion: '0.1.1' })
    assert.equal(composed.warnings.length, 0, `warnings: ${composed.warnings.join('; ')}`)
    assert.equal(composed.profiles.length, 5)
  } finally {
    rmSync(suitesDir, { recursive: true, force: true })
  }
})

test('official struct suite declares native femrs sidecar optionalDependencies and optional WASM peer (ADR-0080)', () => {
  const pkg = JSON.parse(
    readFileSync(join(REPO_ROOT, 'packages', 'bio-suite-struct', 'package.json'), 'utf8'),
  ) as {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
    peerDependencies?: Record<string, string>
    peerDependenciesMeta?: Record<string, { optional?: boolean }>
  }
  assert.equal(
    pkg.dependencies?.['@building-in-one/fem-wasm'],
    undefined,
    'struct suite must not force-install @building-in-one/fem-wasm in dependencies',
  )
  for (const nativePkg of [
    '@building-in-one/fem-native-linux-x64',
    '@building-in-one/fem-native-win32-x64',
    '@building-in-one/fem-native-darwin-arm64',
  ]) {
    assert.ok(
      pkg.optionalDependencies?.[nativePkg],
      `struct suite must declare ${nativePkg} in optionalDependencies`,
    )
  }
  assert.ok(
    pkg.peerDependencies?.['@building-in-one/fem-wasm'],
    'struct suite must declare @building-in-one/fem-wasm as optional peerDependency',
  )
  assert.equal(
    pkg.peerDependenciesMeta?.['@building-in-one/fem-wasm']?.optional,
    true,
    '@building-in-one/fem-wasm peerDependency must be marked optional',
  )
})

test('official cad / struct suites carry the draft-wasm kernel they use', () => {
  for (const suite of ['bio-suite-cad', 'bio-suite-struct']) {
    const pkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'packages', suite, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> }
    assert.ok(
      pkg.dependencies?.['@building-in-one/draft-wasm'],
      `${suite} must install @building-in-one/draft-wasm`,
    )
  }
})
