import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { PROFILES } from './profiles.ts'
import {
  builtInBaseBundlesOf,
  evaluateBundleRemoval,
  filterRunnableBuiltInProfiles,
  loadInstalledBundles,
  mergeProfilesWithInstalledBundles,
} from './user-bundles.ts'

function writeJson(filePath: string, data: unknown): void {
  writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8')
}

test('loadInstalledBundles + mergeProfilesWithInstalledBundles: discovers bundle and appends dynamic profile without shadowing built-ins', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-demo-bundles-'))
  try {
    const bundleDir = join(dir, 'custom-hydraulics')
    mkdirSync(bundleDir, { recursive: true })
    writeFileSync(join(bundleDir, 'index.js'), 'export default class {}\n', 'utf8')
    writeJson(join(bundleDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'hydraulics',
      name: '水工设计',
      version: '0.1.0',
      publisher: { id: 'community' },
      layers: [
        {
          layerId: 'hydraulics',
          manifests: [{ id: 'plugin-hydraulics', entry: './index.js' }],
        },
      ],
    })

    const state = loadInstalledBundles({
      bundlesDir: dir,
      builtInProfileIds: new Set(PROFILES.map((p) => p.id)),
      bioVersion: '0.1.1',
    })
    assert.equal(state.exists, true)
    assert.equal(state.errors.length, 0)
    assert.equal(state.profiles.length, 1)
    assert.equal(state.profiles[0]?.id, 'hydraulics')

    const merged = mergeProfilesWithInstalledBundles(PROFILES, state.profiles)
    assert.equal(merged.length, PROFILES.length + 1)
    assert.equal(merged.at(-1)?.id, 'hydraulics')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('filterRunnableBuiltInProfiles: drops unresolvable built-ins so installed bundles with same id can activate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-demo-slim-bundles-'))
  try {
    const runnableInEmptyRoot = filterRunnableBuiltInProfiles(PROFILES, [dir])
    assert.equal(runnableInEmptyRoot.length, 0)

    const bundleDir = join(dir, 'struct-bundle')
    mkdirSync(bundleDir, { recursive: true })
    writeFileSync(join(bundleDir, 'index.js'), 'export default class {}\n', 'utf8')
    writeJson(join(bundleDir, 'bundle.json'), {
      schemaVersion: 1,
      kind: 'base',
      id: 'struct',
      name: '结构设计（按需 Bundle）',
      version: '0.1.0',
      publisher: { id: 'community' },
      layers: [
        {
          layerId: 'struct-bundle',
          manifests: [{ id: 'plugin-struct-custom', entry: './index.js' }],
        },
      ],
    })

    const state = loadInstalledBundles({
      bundlesDir: dir,
      builtInProfileIds: new Set(runnableInEmptyRoot.map((p) => p.id)),
      bioVersion: '0.1.1',
    })
    assert.equal(state.profiles.length, 1)
    assert.equal(state.profiles[0]?.id, 'struct')

    const merged = mergeProfilesWithInstalledBundles(runnableInEmptyRoot, state.profiles)
    assert.equal(merged.length, 1)
    assert.equal(merged[0]?.id, 'struct')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('evaluateBundleRemoval：唯一激活 Bundle 不可移除；有其它 profile/builtin 可回退时放行', () => {
  // 当前激活的就是唯一已安装 Bundle，且没有可运行内置 profile：必须拦截。
  const blocked = evaluateBundleRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: [],
    installedProfileIds: ['struct'],
  })
  assert.equal(blocked.ok, false)
  if (!blocked.ok) {
    assert.equal(blocked.code, 'last-active-profile')
    assert.match(blocked.message, /不能移除当前激活的 Bundle「struct」/)
    assert.match(blocked.message, /没有任何可用的 profile/)
    assert.match(blocked.message, /bio-bundle-struct/)
  }

  // 还有另一个已安装 Bundle 可回退：放行，并把它列为回退候选。
  const otherBundle = evaluateBundleRemoval({
    activeProfileId: 'modeling',
    removingProfileId: 'modeling',
    builtInProfileIds: [],
    installedProfileIds: ['struct', 'modeling'],
  })
  assert.equal(otherBundle.ok, true)
  if (otherBundle.ok) assert.deepEqual(otherBundle.fallbackProfileIds, ['struct'])

  // 内置 profile 仍可运行：即使只剩内置 profile 也允许移除激活 Bundle。
  const builtinFallback = evaluateBundleRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: ['bim'],
    installedProfileIds: ['struct'],
  })
  assert.equal(builtinFallback.ok, true)
  if (builtinFallback.ok) assert.deepEqual(builtinFallback.fallbackProfileIds, ['bim'])

  // 移除非激活 Bundle、或移除当前激活标识但该标识不是已安装 Bundle：都不拦。
  const inactive = evaluateBundleRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'modeling',
    builtInProfileIds: [],
    installedProfileIds: ['struct', 'modeling'],
  })
  assert.equal(inactive.ok, true)
  const notInstalled = evaluateBundleRemoval({
    activeProfileId: 'struct',
    removingProfileId: 'struct',
    builtInProfileIds: [],
    installedProfileIds: [],
  })
  assert.equal(notInstalled.ok, true)
})


test('BIO_BUNDLES_DIR addon 叠加内置 struct：安装后 struct 含多高层，卸载后恢复纯净 struct', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-demo-addon-overlay-'))
  const repoRoot = resolve(fileURLToPath(new URL('../../..', import.meta.url)))
  const addonSrc = join(repoRoot, 'packages', 'bio-bundle-addon-struct-multistory')
  const appRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
  try {
    const addonDest = join(
      dir,
      'node_modules',
      '@building-in-one',
      'bio-bundle-addon-struct-multistory',
    )
    mkdirSync(addonDest, { recursive: true })
    for (const file of ['package.json', 'bundle.json']) {
      cpSync(join(addonSrc, file), join(addonDest, file))
    }

    const builtInProfileIds = new Set(PROFILES.map((profile) => profile.id))
    const builtInBases = builtInBaseBundlesOf(PROFILES, '0.1.11')
    const state = loadInstalledBundles({
      bundlesDir: dir,
      builtInProfileIds,
      builtInBases,
      bioVersion: '0.1.11',
      extraPluginRoots: [appRoot],
    })
    assert.equal(state.errors.length, 0, JSON.stringify(state.errors))
    assert.equal(state.bundles.length, 1)
    assert.equal(state.profiles.length, 1)
    const overlay = state.profiles[0]
    assert.equal(overlay?.id, 'struct')
    assert.equal(
      overlay?.layers.some((layer) =>
        layer.manifests.some((manifest) => manifest.id === 'bio-plugin-struct-multistory'),
      ),
      true,
      '安装 addon 后 struct profile 应叠加多高层特化',
    )
    const merged = mergeProfilesWithInstalledBundles(PROFILES, state.profiles)
    assert.equal(merged.length, PROFILES.length, '叠加不新增同名以外的 profile')
    const struct = merged.find((profile) => profile.id === 'struct')
    assert.equal(
      struct?.layers.some((layer) =>
        layer.manifests.some((manifest) => manifest.id === 'bio-plugin-struct-multistory'),
      ),
      true,
    )

    // 卸载 addon：扫描不到 addon，合并回到纯净内置 struct。
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const removed = loadInstalledBundles({
      bundlesDir: dir,
      builtInProfileIds,
      builtInBases,
      bioVersion: '0.1.11',
      extraPluginRoots: [appRoot],
    })
    assert.equal(removed.profiles.length, 0)
    const restored = mergeProfilesWithInstalledBundles(PROFILES, removed.profiles)
    const pureStruct = restored.find((profile) => profile.id === 'struct')
    assert.equal(
      pureStruct?.layers.some((layer) =>
        layer.manifests.some((manifest) => manifest.id === 'bio-plugin-struct-multistory'),
      ),
      false,
      '卸载 addon 后不得残留多高层插件',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
