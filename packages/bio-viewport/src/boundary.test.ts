/**
 * 边界防回归：`bio-viewport` 是三维视口**内核**，不能反向依赖业务。
 *
 * 断言（Phase 1）：
 *  1. 运行时代码（非测试）只允许相对 import 与 `three`（含 `three/...` 子路径）
 *     —— 不 import `bio-ui` / 任何 `bio-plugin-*` / 任何领域包；
 *  2. `package.json` 把 `three` 声明为 **peerDependency**（Phase 1 起），
 *     且不把任何工作区包或 `bio-ui` 写进 dependencies；
 *  3. `exports` 只暴露 `.` 与 `./testing`，不暴露内部路径；
 *  4. `BIO_VIEWPORT_VERSION` 与 `package.json` 版本一致，防止两个真值漂移。
 */

import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import { BIO_VIEWPORT_VERSION } from './index.ts'

const SRC_DIR = dirname(fileURLToPath(import.meta.url))
const PACKAGE_JSON = join(SRC_DIR, '..', 'package.json')

interface PackageManifest {
  readonly version?: string
  readonly dependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
  readonly devDependencies?: Readonly<Record<string, string>>
  readonly exports?: Readonly<Record<string, unknown>>
}

const manifest = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8')) as PackageManifest

function collectRuntimeSources(dir: string): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...collectRuntimeSources(path))
      continue
    }
    if (!entry.name.endsWith('.ts')) continue
    if (entry.name.endsWith('.test.ts')) continue
    files.push(path)
  }
  return files
}

/** 抽 `import ... from 'x'`、`export ... from 'x'` 与动态 `import('x')`。 */
function importSpecifiers(source: string): string[] {
  const specifiers: string[] = []
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ]
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      const specifier = match[1]
      if (specifier !== undefined) specifiers.push(specifier)
    }
  }
  return specifiers
}

const isAllowedRuntimeSpecifier = (specifier: string): boolean =>
  specifier.startsWith('./') ||
  specifier.startsWith('../') ||
  specifier === 'three' ||
  specifier.startsWith('three/')

test('运行时代码只允许相对 import 与 three（不依赖业务包）', () => {
  const sources = collectRuntimeSources(SRC_DIR)
  assert.ok(sources.length >= 5, '至少应扫描到 index/contracts/testing/host 源码')
  for (const file of sources) {
    const source = readFileSync(file, 'utf8')
    for (const specifier of importSpecifiers(source)) {
      assert.ok(
        isAllowedRuntimeSpecifier(specifier),
        `${file} 出现不允许的 import：${specifier}；` +
          'bio-viewport 内核只允许相对路径与 three，不得依赖 bio-ui / bio-plugin-* / 领域包。',
      )
    }
  }
})

test('three 是 peerDependency（Phase 1 起）', () => {
  assert.ok(
    manifest.peerDependencies !== undefined && manifest.peerDependencies['three'] !== undefined,
    'Phase 1 起 three 必须是 peerDependency（宿主实现使用，但不重复打包）。',
  )
  for (const field of ['dependencies', 'optionalDependencies'] as const) {
    const deps = manifest[field]
    if (deps === undefined) continue
    for (const name of Object.keys(deps)) {
      assert.notEqual(
        name,
        'three',
        `three 只能声明为 peerDependency（+ devDependency），不能写进 ${field}。`,
      )
      assert.ok(
        !name.startsWith('@building-in-one/'),
        `bio-viewport 不允许依赖工作区包（${field}: ${name}）。`,
      )
    }
  }
  // devDependency 里的 three 只用于本仓 build/test，不进入发布依赖。
  assert.equal(
    manifest.devDependencies?.['three'],
    manifest.peerDependencies?.['three'],
    'devDependency 的 three 版本应与 peerDependency 一致，避免本地/消费方漂移。',
  )
  for (const name of Object.keys(manifest.devDependencies ?? {})) {
    assert.ok(
      !name.startsWith('@building-in-one/'),
      `bio-viewport 的 devDependencies 不允许出现工作区包：${name}`,
    )
  }
})

test('exports 只暴露 . 与 ./testing', () => {
  const keys = Object.keys(manifest.exports ?? {}).sort()
  assert.deepEqual(keys, ['.', './testing'])
})

test('BIO_VIEWPORT_VERSION 与 package.json 一致', () => {
  assert.equal(BIO_VIEWPORT_VERSION, manifest.version)
})
