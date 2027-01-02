import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  readPackageVersion,
  resolveBundledOrDocsDir,
  resolveDraftFixturesDir,
  resolveOptionalPackageEntryFromDir,
  resolvePackageDistDir,
  resolvePackageRoot,
  resolveSiblingScript,
} from './runtime-paths.ts'

test('resolvePackageRoot resolves bio-demo-web root from both src and dist', () => {
  const fromSrc = resolvePackageRoot(import.meta.url)
  assert.equal(existsSync(join(fromSrc, 'package.json')), true)
  assert.equal(existsSync(join(fromSrc, 'public', 'index.html')), true)

  const distPath = pathToFileURL(join(fromSrc, 'dist', 'src', 'runtime-paths.js')).href
  assert.equal(resolvePackageRoot(distPath), fromSrc)
})

test('readPackageVersion reads the package root package.json from both src and dist/server.js layouts', () => {
  // 真实包根：源码入口与发布入口必须拿到同一份版本号（不能回退到写死的旧值）。
  const fromSrc = resolvePackageRoot(import.meta.url)
  const expected = (
    JSON.parse(readFileSync(join(fromSrc, 'package.json'), 'utf8')) as { version: string }
  ).version
  assert.equal(readPackageVersion(fromSrc), expected)

  // 发布布局：入口在 <pkg>/dist/server.js，package.json 在包根；模拟其解析链。
  const dir = mkdtempSync(join(tmpdir(), 'bio-package-version-'))
  try {
    mkdirSync(join(dir, 'dist'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'bio-server', version: '2.3.4' }))
    writeFileSync(join(dir, 'dist', 'server.js'), '')
    const fromDist = resolvePackageRoot(pathToFileURL(join(dir, 'dist', 'server.js')).href)
    assert.equal(fromDist, dir)
    assert.equal(readPackageVersion(fromDist), '2.3.4')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveSiblingScript matches caller extension (.ts vs compiled .js)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-runtime-paths-'))
  try {
    writeFileSync(join(dir, 'caller.ts'), '')
    writeFileSync(join(dir, 'caller.js'), '')
    writeFileSync(join(dir, 'worker.ts'), '')
    writeFileSync(join(dir, 'worker.js'), '')

    const tsCaller = pathToFileURL(join(dir, 'caller.ts')).href
    const jsCaller = pathToFileURL(join(dir, 'caller.js')).href
    assert.ok(resolveSiblingScript(tsCaller, 'worker').href.endsWith('/worker.ts'))
    assert.ok(resolveSiblingScript(jsCaller, 'worker').href.endsWith('/worker.js'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolvePackageDistDir resolves workspace/npm packages via Node package resolution', () => {
  for (const pkg of [
    '@building-in-one/bio-ui',
    '@building-in-one/bio-core',
    '@building-in-one/bio-i18n',
    '@building-in-one/bio-struct-analysis',
  ]) {
    const distDir = resolvePackageDistDir(pkg, import.meta.url)
    assert.equal(existsSync(join(distDir, 'index.js')), true, `${pkg} should resolve dist/index.js`)
  }
})

test('resolveOptionalPackageEntryFromDir resolves a kernel shipped inside an installed bundle dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bundle-kernel-'))
  try {
    const pkgDir = join(dir, 'node_modules', '@building-in-one', 'fem-wasm')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@building-in-one/fem-wasm', main: 'femrs.js' }))
    writeFileSync(join(pkgDir, 'femrs.js'), '')

    assert.equal(
      resolveOptionalPackageEntryFromDir('@building-in-one/fem-wasm', dir),
      join(pkgDir, 'femrs.js'),
    )
    assert.equal(resolveOptionalPackageEntryFromDir('@building-in-one/missing-kernel', dir), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveOptionalPackageEntryFromDir can see a kernel installed after the first lookup (Node package.json negative cache)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-bundle-kernel-late-'))
  try {
    // 服务端启动时先查一次（Bundle 尚未安装）——Node 会把 package.json 不存在缓存进进程；
    // 运行期安装 Bundle 后必须仍能发现内核（struct 切换到 femrs fiber 的真实失败路径）。
    assert.equal(
      resolveOptionalPackageEntryFromDir('@building-in-one/late-kernel', dir),
      undefined,
    )

    const pkgDir = join(dir, 'node_modules', '@building-in-one', 'late-kernel')
    mkdirSync(join(pkgDir, 'pkg'), { recursive: true })
    writeFileSync(
      join(pkgDir, 'package.json'),
      JSON.stringify({
        name: '@building-in-one/late-kernel',
        exports: {
          '.': { types: './kernel.d.ts', default: './kernel.js' },
          './io': { types: './pkg/io.d.ts', default: './pkg/io.js' },
        },
      }),
    )
    writeFileSync(join(pkgDir, 'kernel.js'), '')
    writeFileSync(join(pkgDir, 'pkg', 'io.js'), '')

    assert.equal(
      resolveOptionalPackageEntryFromDir('@building-in-one/late-kernel', dir),
      realpathSync(join(pkgDir, 'kernel.js')),
      '根入口应通过 exports.default 解析',
    )
    assert.equal(
      resolveOptionalPackageEntryFromDir('@building-in-one/late-kernel/io', dir),
      realpathSync(join(pkgDir, 'pkg', 'io.js')),
      '子路径入口应通过 exports 解析',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveBundledOrDocsDir prefers env override, then assets/, then repo docs/', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-assets-'))
  const envKey = 'BIO_TEST_ASSETS_DIR_OVERRIDE'
  try {
    const repoFallback = resolveBundledOrDocsDir(root, 'ai-tools', envKey)
    assert.ok(repoFallback.endsWith(join('docs', 'ai-tools')))

    const bundledDir = join(root, 'assets', 'ai-tools')
    mkdirSync(bundledDir, { recursive: true })
    assert.equal(resolveBundledOrDocsDir(root, 'ai-tools', envKey), bundledDir)

    // 配置值按绝对路径解析后原样使用：用临时目录拼一个跨平台绝对路径，
    // 不用 '/tmp/...' 这类只在 POSIX 下才"绝对且不变"的字面量。
    const custom = join(root, 'custom-ai-tools')
    process.env[envKey] = custom
    assert.equal(resolveBundledOrDocsDir(root, 'ai-tools', envKey), custom)
  } finally {
    delete process.env[envKey]
    rmSync(root, { recursive: true, force: true })
  }
})

test('resolveDraftFixturesDir prefers bundled assets/draft-fixtures before bio-draft package', () => {
  const realRoot = resolvePackageRoot(import.meta.url)
  const fromBioDraft = resolveDraftFixturesDir(realRoot, import.meta.url)
  assert.equal(existsSync(fromBioDraft), true)

  const tempRoot = mkdtempSync(join(tmpdir(), 'bio-draft-assets-'))
  try {
    const bundled = join(tempRoot, 'assets', 'draft-fixtures')
    mkdirSync(bundled, { recursive: true })
    assert.equal(resolveDraftFixturesDir(tempRoot, import.meta.url), bundled)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
