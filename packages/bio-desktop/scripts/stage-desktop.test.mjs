import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { pnpmInvocation, quoteWindowsShellArg } from './stage-desktop.mjs'
import {
  buildNsisSilentInstallArgs,
  buildNsisSilentUninstallArgs,
  parseSmokeArgs,
  runPackagedServerSmoke,
  verifyPackagedResources,
} from './smoke-desktop-package.mjs'
import {
  checkRuntimeImportGraph,
  extractStaticRuntimeSpecifiers,
  packageNameOf,
  stripComments,
} from '../../../scripts/check-server-runtime-imports.mjs'

test('Windows 参数引用：含空格路径整体加引号，普通参数保持原样', () => {
  assert.equal(
    quoteWindowsShellArg('C:\\Users\\Alice Smith\\bio\\packages\\bio-desktop\\stage'),
    '"C:\\Users\\Alice Smith\\bio\\packages\\bio-desktop\\stage"',
  )
  assert.equal(quoteWindowsShellArg('--prod'), '--prod')
  assert.equal(quoteWindowsShellArg('@building-in-one/bio-server'), '@building-in-one/bio-server')
  assert.equal(quoteWindowsShellArg('C:\\repo\\a&b'), '"C:\\repo\\a&b"')
})

test('Windows 参数引用：无法安全放进 cmd.exe 的字符直接拒绝', () => {
  for (const value of ['C:\\repo\\a"b', 'C:\\repo\\a\nb', 'C:\\repo\\100% Real']) {
    assert.throws(() => quoteWindowsShellArg(value), /不安全字符/)
  }
})

test('pnpmInvocation：Windows 走 cmd.exe 时引用每个参数，POSIX 不引用', () => {
  const windows = pnpmInvocation(
    ['deploy', '--prod', 'C:\\Users\\Alice Smith\\stage\\server'],
    'win32',
  )
  assert.equal(windows.command, 'pnpm.cmd')
  assert.equal(windows.shell, true)
  assert.deepEqual(windows.args, ['deploy', '--prod', '"C:\\Users\\Alice Smith\\stage\\server"'])

  const posix = pnpmInvocation(['deploy', '/home/a b/stage'], 'linux')
  assert.equal(posix.command, 'pnpm')
  assert.equal(posix.shell, false)
  assert.deepEqual(posix.args, ['deploy', '/home/a b/stage'])
})

test('parseSmokeArgs 与 NSIS 静默参数构造', () => {
  assert.throws(() => parseSmokeArgs([]), /必须提供/)
  assert.throws(
    () => parseSmokeArgs(['--resources', '/a', '--nsis-installer', '/b.exe']),
    /只能二选一/,
  )
  const parsed = parseSmokeArgs(['--resources', './stage/resources', '--electron-run-as-node', '--timeout-ms', '15000'])
  assert.equal(parsed.electronRunAsNode, true)
  assert.equal(parsed.timeoutMs, 15000)
  assert.ok(parsed.resources?.endsWith('stage/resources') || parsed.resources?.endsWith('stage\\resources'))

  assert.deepEqual(
    buildNsisSilentInstallArgs('C:\\Temp\\BiO Install Test'),
    ['/S', '/D=C:\\Temp\\BiO Install Test'],
  )
  assert.deepEqual(
    buildNsisSilentUninstallArgs('C:\\Temp\\BiO Install Test'),
    ['/S', '_?=C:\\Temp\\BiO Install Test'],
  )
  assert.throws(() => buildNsisSilentInstallArgs('C:\\Bad"Path'), /非法字符/)
})

test('verifyPackagedResources 缺失必要文件时明确报错', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-verify-res-'))
  try {
    assert.throws(() => verifyPackagedResources(dir), /缺少必要文件/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('check-server-runtime-imports：识别间接 devDependencies 导入并忽略注释与纯类型导入', () => {
  const sample = `
    // import { fake } from '@building-in-one/bio-plugin-struct-tools'
    /* import { fake2 } from '@building-in-one/bio-plugin-norm-cn' */
    import type { Foo } from '@building-in-one/bio-plugin-struct-tools'
    import { type Bar, type Baz } from '@building-in-one/bio-plugin-norm-cn'
    import { real } from '@building-in-one/bio-core'
    import { helper } from './helper.ts'
    export { x } from '@building-in-one/bio-draft/subpath'
  `
  assert.equal(stripComments('// comment\nconst a = 1').trim(), 'const a = 1')
  assert.deepEqual(extractStaticRuntimeSpecifiers(sample, true), [
    '@building-in-one/bio-core',
    './helper.ts',
    '@building-in-one/bio-draft/subpath',
  ])
  assert.equal(packageNameOf('@building-in-one/bio-draft/subpath'), '@building-in-one/bio-draft')
  assert.equal(packageNameOf('node:fs'), null)
  assert.equal(packageNameOf('./helper.ts'), null)

  const repo = mkdtempSync(join(tmpdir(), 'bio-import-graph-'))
  try {
    mkdirSync(join(repo, 'examples', 'bio-demo-web', 'src'), { recursive: true })
    writeFileSync(
      join(repo, 'examples', 'bio-demo-web', 'server.ts'),
      `import { helper } from './src/helper.ts'\nexport const ok = helper\n`,
    )
    writeFileSync(
      join(repo, 'examples', 'bio-demo-web', 'src', 'helper.ts'),
      `import { structTools } from '@building-in-one/bio-plugin-struct-tools'\nexport const helper = structTools\n`,
    )
    const result = checkRuntimeImportGraph({
      repoRoot: repo,
      entryRelativePaths: ['examples/bio-demo-web/server.ts'],
      dependencies: new Set(['@building-in-one/bio-core']),
      devDependencies: new Set(['@building-in-one/bio-plugin-struct-tools']),
    })
    assert.equal(result.visitedCount, 2)
    assert.equal(result.violations.length, 1)
    assert.equal(result.violations[0].packageName, '@building-in-one/bio-plugin-struct-tools')
    assert.equal(result.violations[0].inDevDependencies, true)
    assert.deepEqual(result.violations[0].chain, [
      'examples/bio-demo-web/server.ts',
      'examples/bio-demo-web/src/helper.ts',
    ])
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

function createMockResourcesDir(serverScript) {
  const dir = mkdtempSync(join(tmpdir(), 'bio-smoke-mock-'))
  const write = (rel, content) => {
    const abs = join(dir, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, content, 'utf8')
  }
  write('server/package.json', '{"type":"module"}\n')
  write('server/dist/server.js', serverScript)
  write('server/node_modules/@building-in-one/bio-draft/package.json', '{}')
  write('server/node_modules/@building-in-one/bio-core/package.json', '{}')
  write('server/node_modules/npm/bin/npm-cli.js', '')
  write('bundled-bundles/node_modules/@building-in-one/bio-bundle-modeling/bundle.json', '{"id":"modeling"}')
  write(
    'bundled-bundles/node_modules/@building-in-one/bio-bundle-modeling/node_modules/@building-in-one/bio-plugin-cad3d/package.json',
    '{}',
  )
  return dir
}

test('runPackagedServerSmoke：服务端缺少依赖提前退出时立刻失败并透出日志', async () => {
  const dir = createMockResourcesDir(
    `import '@building-in-one/nonexistent-dev-only-plugin'\n`,
  )
  try {
    await assert.rejects(
      () => runPackagedServerSmoke({ resourcesDir: dir, timeoutMs: 5_000 }),
      /ERR_MODULE_NOT_FOUND/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runPackagedServerSmoke：正常播种 modeling 并校验 /api/health、/api/profile 与首页', async () => {
  const dir = createMockResourcesDir(`
    import { existsSync } from 'node:fs'
    import { createServer } from 'node:http'
    import { join } from 'node:path'

    const seeded = existsSync(
      join(process.env.BIO_BUNDLES_DIR, 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'bundle.json'),
    )
    const server = createServer((req, res) => {
      if (req.url === '/api/health') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, version: '0.1.11', profile: seeded ? 'modeling' : null }))
        return
      }
      if (req.url === '/api/profile') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          profile: { id: seeded ? 'modeling' : 'empty' },
          plugins: ['bio-plugin-cad3d'],
          failed: [],
          capabilities: { cad3d: seeded },
        }))
        return
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><html><body>BiO</body></html>')
    })
    server.listen(Number(process.env.PORT), '127.0.0.1')
  `)
  try {
    await runPackagedServerSmoke({ resourcesDir: dir, timeoutMs: 10_000 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
