import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  applyPackageUpdates,
  checkForUpdates,
  compareSemver,
  isAllowedPackageName,
  isBreakingUpgrade,
  isValidNpmPackageSpec,
  rollbackSnapshot,
  validateRegistryUrl,
} from './index.ts'

test('semver 比较与破坏性升级判定', () => {
  assert.equal(compareSemver('0.2.0', '0.1.0'), 1)
  assert.equal(compareSemver('0.1.0', '0.1.0'), 0)
  assert.equal(compareSemver('0.1.0', '0.1.0-alpha.1'), 1)
  assert.equal(isBreakingUpgrade('0.1.0', '0.1.5'), false)
  assert.equal(isBreakingUpgrade('0.1.0', '0.2.0'), true)
  assert.equal(isBreakingUpgrade('1.2.0', '2.0.0'), true)
  assert.equal(isBreakingUpgrade('1.2.0', '1.9.0'), false)
})

test('包名白名单仅放行 @building-in-one/*', () => {
  assert.equal(isAllowedPackageName('@building-in-one/bio'), true)
  assert.equal(isAllowedPackageName('@building-in-one/bio-core'), true)
  assert.equal(isAllowedPackageName('evil-pkg'), false)
  assert.equal(isAllowedPackageName('@building-in-one/bio; rm -rf /'), false)
})

test('checkForUpdates：关闭时跳过网络请求', async () => {
  let called = false
  const status = await checkForUpdates({
    packageName: '@building-in-one/bio',
    currentVersion: '0.1.0',
    enabled: false,
    fetchImpl: async () => {
      called = true
      return new Response('{}', { status: 200 })
    },
  })
  assert.equal(called, false)
  assert.equal(status.enabled, false)
  assert.equal(status.hasUpdate, false)
})

test('checkForUpdates：拉取最新版本、写入缓存并命中缓存', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-updater-test-'))
  try {
    const cachePath = join(dir, 'update-cache.json')
    let fetchCount = 0
    const mockFetch: typeof fetch = async () => {
      fetchCount++
      return new Response(JSON.stringify({ version: '0.2.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    const first = await checkForUpdates({
      packageName: '@building-in-one/bio',
      currentVersion: '0.1.0',
      cachePath,
      fetchImpl: mockFetch,
    })
    assert.equal(fetchCount, 1)
    assert.equal(first.hasUpdate, true)
    assert.equal(first.isBreaking, true)
    assert.equal(first.latestVersion, '0.2.0')
    assert.equal(first.fromCache, false)

    const second = await checkForUpdates({
      packageName: '@building-in-one/bio',
      currentVersion: '0.1.0',
      cachePath,
      fetchImpl: mockFetch,
    })
    assert.equal(fetchCount, 1, 'TTL 内应命中本地缓存')
    assert.equal(second.fromCache, true)
    assert.equal(second.latestVersion, '0.2.0')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkForUpdates：离线失败不抛异常', async () => {
  const status = await checkForUpdates({
    packageName: '@building-in-one/bio',
    currentVersion: '0.1.0',
    fetchImpl: async () => {
      throw new Error('ENOTFOUND')
    },
  })
  assert.equal(status.hasUpdate, false)
  assert.equal(status.latestVersion, null)
  assert.match(status.error ?? '', /ENOTFOUND/)
})

test('applyPackageUpdates：拒绝非法包名并在安装失败时自动回滚快照', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-updater-apply-'))
  try {
    const pkgPath = join(dir, 'package.json')
    const original = JSON.stringify({ name: 'runtime', version: '0.1.0' }, null, 2)
    writeFileSync(pkgPath, original, 'utf8')

    const rejected = await applyPackageUpdates({
      targetDir: dir,
      packages: [{ name: 'not-official', version: '1.0.0' }],
    })
    assert.equal(rejected.ok, false)
    assert.match(rejected.message, /不允许更新非官方包/)

    const failed = await applyPackageUpdates({
      targetDir: dir,
      packages: [{ name: '@building-in-one/bio', version: '0.2.0' }],
      npmBin: '__nonexistent_npm_binary__',
    })
    assert.equal(failed.ok, false)
    assert.equal(failed.rolledBack, true)
    assert.equal(readFileSync(pkgPath, 'utf8'), original)
    assert.equal(rollbackSnapshot(dir), true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('第三方插件包说明与 registry 地址校验', () => {
  assert.equal(isValidNpmPackageSpec('bio-plugin-beam'), true)
  assert.equal(isValidNpmPackageSpec('@acme/bio-plugin-beam'), true)
  assert.equal(isValidNpmPackageSpec('@acme/bio-plugin-beam@1.2.3'), true)
  assert.equal(isValidNpmPackageSpec('bio-plugin-beam@latest'), true)
  assert.equal(isValidNpmPackageSpec('--registry=https://evil.test'), false)
  assert.equal(isValidNpmPackageSpec('foo@^1.0.0'), false)
  assert.equal(isValidNpmPackageSpec('foo;rm -rf /'), false)
  assert.equal(validateRegistryUrl('https://registry.npmmirror.com/'), 'https://registry.npmmirror.com')
  assert.equal(validateRegistryUrl('file:///etc/passwd'), null)
})
