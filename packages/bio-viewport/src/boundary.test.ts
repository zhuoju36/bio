/**
 * 边界防回归：`bio-viewport` 是三维视口**内核**，不能反向依赖业务。
 *
 * 断言（Phase 0）：
 *  1. 运行时代码（非测试）只允许相对 import —— 不 import three / DOM /
 *     `bio-ui` / 任何 `bio-plugin-*` / 任何领域包；
 *  2. `package.json` 没有 `three` 依赖或 peerDependency（Phase 0 明确不带
 *     three；Phase 1 才按路线图加 peerDependency）；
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

test('运行时代码只允许相对 import（不依赖 three / DOM / 业务包）', () => {
  const sources = collectRuntimeSources(SRC_DIR)
  assert.ok(sources.length >= 3, '应至少扫描到 index/contracts/testing 三份源码')
  for (const file of sources) {
    const source = readFileSync(file, 'utf8')
    for (const specifier of importSpecifiers(source)) {
      assert.ok(
        specifier.startsWith('./') || specifier.startsWith('../'),
        `${file} 出现非相对 import：${specifier}；` +
          'bio-viewport 内核不得依赖 three / bio-ui / bio-plugin-* / 领域包。',
      )
    }
  }
})

test('package.json 没有 three 依赖或 peerDependency', () => {
  for (const field of [
    'dependencies',
    'peerDependencies',
    'optionalDependencies',
  ] as const) {
    const deps = manifest[field]
    if (deps === undefined) continue
    for (const name of Object.keys(deps)) {
      assert.notEqual(
        name,
        'three',
        `Phase 0 的 bio-viewport 不允许声明 ${field} "three"；` +
          'three 只在 Phase 1 抽取 renderer 时才作为 peerDependency 引入。',
      )
      assert.ok(
        !name.startsWith('@building-in-one/'),
        `bio-viewport 不允许依赖工作区包（${field}: ${name}）。`,
      )
    }
  }
})

test('exports 只暴露 . 与 ./testing', () => {
  const keys = Object.keys(manifest.exports ?? {}).sort()
  assert.deepEqual(keys, ['.', './testing'])
})

test('BIO_VIEWPORT_VERSION 与 package.json 一致', () => {
  assert.equal(BIO_VIEWPORT_VERSION, manifest.version)
})
