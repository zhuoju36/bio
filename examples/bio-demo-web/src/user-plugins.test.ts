import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

import { resolvePluginClient } from '@building-in-one/bio-host'

import { applyOverrides, pluginList } from './plugin-overrides.ts'
import { CAD_ONLY_PROFILE } from './profiles.ts'
import { DIRECTORY_LINK_TYPE } from './test-platform.ts'
import {
  composeProfileWithUserPlugins,
  loadExternalUserPlugins,
  resolveSafePluginStaticFile,
  userPluginIdsInProfile,
} from './user-plugins.ts'

test('loadExternalUserPlugins + composeProfileWithUserPlugins：合入 profile、支持插件开关与客户端目录解析', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-demo-user-plugins-'))
  try {
    const extDir = join(root, 'custom-panel')
    mkdirSync(join(extDir, 'client'), { recursive: true })
    writeFileSync(join(extDir, 'index.js'), 'export function apply() {}\n', 'utf8')
    writeFileSync(join(extDir, 'client', 'index.js'), 'export const panel = 1\n', 'utf8')
    writeFileSync(
      join(extDir, 'bio.plugin.json'),
      JSON.stringify({
        id: 'custom-panel',
        name: 'Custom Panel',
        entry: './index.js',
        client: './client/index.js',
      }),
      'utf8',
    )

    // 损坏条目应生成 warning，但不影响合法插件加载
    const brokenDir = join(root, 'broken-plugin')
    mkdirSync(brokenDir, { recursive: true })
    writeFileSync(join(brokenDir, 'bio.plugin.json'), '{ invalid json', 'utf8')

    const warnings: string[] = []
    const state = loadExternalUserPlugins({
      pluginsDir: root,
      warn: (msg) => warnings.push(msg),
    })
    assert.equal(state.plugins.length, 1)
    assert.equal(state.errors.length, 1)
    assert.equal(warnings.length, 1)

    const composed = composeProfileWithUserPlugins(CAD_ONLY_PROFILE, state.plugins)
    const entries = pluginList(composed, [])
    const extEntry = entries.find((item) => item.id === 'custom-panel')
    assert.ok(extEntry)
    assert.equal(extEntry.client, true)
    assert.equal(extEntry.enabled, true)

    // 支持禁用外部插件
    const filtered = applyOverrides(composed, ['custom-panel'])
    assert.equal(
      pluginList(filtered.profile, []).some((item) => item.id === 'custom-panel'),
      false,
    )

    // 客户端入口解析正确且支持安全静态文件路径校验
    const clientEntry = resolvePluginClient(state.plugins[0]!.manifest, process.cwd())
    assert.ok(clientEntry)
    const clientDir = dirname(clientEntry)
    assert.equal(resolveSafePluginStaticFile(clientDir, 'index.js'), join(clientDir, 'index.js'))
    assert.equal(resolveSafePluginStaticFile(clientDir, '../index.js'), null)
    assert.equal(resolveSafePluginStaticFile(clientDir, '%ZZ'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveSafePluginStaticFile：拒绝指向插件目录之外的符号链接', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-demo-static-symlink-'))
  const clientDir = join(root, 'client')
  const outside = join(root, 'outside')
  mkdirSync(clientDir, { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(join(outside, 'secret.txt'), 'top-secret', 'utf8')
  // 目录软链（Windows 上是 junction，创建不需要特权）足以覆盖 realpath 越界判定：
  // 这条测的是"软链逃逸防护"，不是文件软链本身。
  symlinkSync(outside, join(clientDir, 'leak'), DIRECTORY_LINK_TYPE)
  try {
    assert.equal(resolveSafePluginStaticFile(clientDir, 'leak/secret.txt'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('userPluginIdsInProfile：与内置插件 id 冲突被跳过的外部插件不会标为 user 来源', () => {
  const builtInId = CAD_ONLY_PROFILE.layers[0]!.manifests[0]!.id
  const warnings: string[] = []
  const composed = composeProfileWithUserPlugins(
    CAD_ONLY_PROFILE,
    [
      {
        manifest: { id: builtInId, entry: 'file:///tmp/shadow/index.js', trustLevel: 'community' },
        source: 'user-dropin',
        rootDir: '/tmp/shadow',
      },
      {
        manifest: { id: 'ext-valid', entry: 'file:///tmp/ext-valid/index.js', trustLevel: 'community' },
        source: 'user-dropin',
        rootDir: '/tmp/ext-valid',
      },
    ],
    (msg) => warnings.push(msg),
  )

  const activeUserIds = userPluginIdsInProfile(composed)
  assert.equal(activeUserIds.has(builtInId), false)
  assert.equal(activeUserIds.has('ext-valid'), true)
  assert.equal(warnings.length, 1)
})
