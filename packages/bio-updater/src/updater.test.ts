import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'

import {
  applyPackageUpdates,
  checkForUpdates,
  checkUserPluginUpdates,
  compareSemver,
  installUserPlugin,
  isAllowedPackageName,
  isBreakingUpgrade,
  isSafePluginIdentifier,
  isValidNpmPackageName,
  isValidNpmPackageSpec,
  removeUserPlugin,
  resolveBundledNpmCliScript,
  resolveNpmCliScript,
  resolveNpmInvocation,
  rollbackSnapshot,
  runNpmCommand,
  saveSnapshot,
  updateUserPlugins,
  validateRegistryUrl,
  type ScanUserPluginsFn,
} from './index.ts'

/** 假 npm 是 POSIX shebang 脚本：Windows 需要真实 npm.cmd + shell，无法直接 spawn。 */
const POSIX_FAKE_NPM_SKIP = '需要 POSIX 可执行假 npm（Windows 需真实 npm.cmd）'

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
  assert.equal(isValidNpmPackageName('bio-plugin-beam'), true)
  assert.equal(isValidNpmPackageName('../evil'), false)
  assert.equal(isValidNpmPackageSpec('bio-plugin-beam'), true)
  assert.equal(isValidNpmPackageSpec('@acme/bio-plugin-beam'), true)
  assert.equal(isValidNpmPackageSpec('@acme/bio-plugin-beam@1.2.3'), true)
  assert.equal(isValidNpmPackageSpec('bio-plugin-beam@latest'), true)
  assert.equal(isValidNpmPackageSpec('--registry=https://evil.test'), false)
  assert.equal(isValidNpmPackageSpec('foo@^1.0.0'), false)
  assert.equal(isValidNpmPackageSpec('foo;rm -rf /'), false)
  assert.equal(validateRegistryUrl('https://registry.npmmirror.com/'), 'https://registry.npmmirror.com')
  assert.equal(validateRegistryUrl('http://localhost:4873/npm/'), 'http://localhost:4873/npm')
  assert.equal(validateRegistryUrl('file:///etc/passwd'), null)
  // 禁止空白与 shell / cmd.exe 元字符
  assert.equal(validateRegistryUrl('https://evil.test/a b'), null)
  assert.equal(validateRegistryUrl('https://evil.test/&calc'), null)
  assert.equal(validateRegistryUrl('https://evil.test/|dir'), null)
  assert.equal(validateRegistryUrl('https://evil.test/;id'), null)
  assert.equal(validateRegistryUrl('https://evil.test/%PATH%'), null)
  assert.equal(validateRegistryUrl('https://evil.test/"x"'), null)
  assert.equal(validateRegistryUrl('https://evil.test/$HOME'), null)
  assert.equal(validateRegistryUrl('https://evil.test/`id`'), null)
  assert.equal(validateRegistryUrl('https://evil.test/\\share'), null)
})

test('Windows npm-cli.js 直调解析与自定义 .cmd 参数元字符拦截', async () => {
  const execPath = 'C:\\Program Files\\nodejs\\node.exe'
  const companionCli = join(dirname(execPath), 'node_modules/npm/bin/npm-cli.js')
  const envCli = 'C:\\Users\\Alice Smith\\npm\\npm-cli.js'

  // 1. npm_execpath 指向 npm-cli.js 且存在时优先使用且 shell: false
  assert.equal(
    resolveNpmCliScript({ npm_execpath: envCli }, execPath, (p) => p === envCli),
    envCli,
  )
  // 2. npm_execpath 为 pnpm.cjs 等非 npm-cli.js 时回落到伴随 npm-cli.js
  assert.equal(
    resolveNpmCliScript({ npm_execpath: '/opt/pnpm.cjs' }, execPath, (p) => p === companionCli),
    companionCli,
  )

  // 2b. 相对 npm_execpath 先按当前工作目录解析再检查存在性
  const relativeCli = join('node_modules', 'npm', 'bin', 'npm-cli.js')
  const resolvedRelative = resolve(relativeCli)
  assert.equal(
    resolveNpmCliScript({ npm_execpath: relativeCli }, execPath, (p) => p === resolvedRelative),
    resolvedRelative,
  )

  const winInvocation = resolveNpmInvocation(
    { args: ['install', '--prefix', 'C:\\Users\\Alice Smith\\plugins', 'pkg'] },
    'win32',
    { npm_execpath: envCli },
    execPath,
    (p) => p === envCli,
  )
  assert.equal(winInvocation.ok, true)
  if (winInvocation.ok) {
    assert.equal(winInvocation.command, execPath)
    assert.equal(winInvocation.shell, false)
    assert.equal(winInvocation.env?.['ELECTRON_RUN_AS_NODE'], '1')
    assert.deepEqual(winInvocation.args, [
      envCli,
      'install',
      '--prefix',
      'C:\\Users\\Alice Smith\\plugins',
      'pkg',
    ])
  }

  // 3. 自定义 .cmd/.bat 且需要 shell: true 时拦截 cmd.exe 元字符
  for (const badArg of [
    'foo&calc',
    'foo|dir',
    'foo>out',
    'foo^bar',
    'foo%OS%',
    'foo"bar',
    'a\nb',
    'foo bar',
    'foo!VAR!',
    '(calc)',
  ]) {
    const blocked = resolveNpmInvocation(
      { npmBin: 'C:\\tools\\custom-npm.cmd', args: ['install', badArg] },
      'win32',
      {},
      execPath,
      () => false,
    )
    assert.equal(blocked.ok, false, `expected ${badArg} to be rejected`)
  }

  const safeCmd = resolveNpmInvocation(
    { npmBin: 'C:\\tools\\custom-npm.cmd', args: ['install', 'clean-pkg'] },
    'win32',
    {},
    execPath,
    () => false,
  )
  assert.equal(safeCmd.ok, true)
  if (safeCmd.ok) {
    assert.equal(safeCmd.shell, true)
    assert.equal(safeCmd.env, undefined, '自定义 .cmd 不需要 ELECTRON_RUN_AS_NODE')
  }

  // 非 Windows 平台默认也保持 shell: false
  const runBadOnPosix = await runNpmCommand({
    cwd: tmpdir(),
    npmBin: '__nonexistent_npm_binary__',
    args: ['--version'],
  })
  assert.notEqual(runBadOnPosix.code, 0)
})

test('随包 npm：桌面没有系统 npm 时仍通过 npm-cli.js 安装 Bundle', () => {
  const bundledCli = resolveBundledNpmCliScript()
  if (bundledCli === null) throw new Error('bio-updater 必须随包携带 npm CLI')
  assert.match(bundledCli, /[\\/]npm[\\/]bin[\\/]npm-cli\.js$/)

  const existsBundledOnly = (path: string): boolean => path === bundledCli
  const windows = resolveNpmInvocation(
    {
      args: [
        'install',
        '--prefix',
        'C:\\Users\\Alice Smith\\AppData\\Roaming\\BiO\\bundles',
        '@building-in-one/bio-bundle-struct',
      ],
    },
    'win32',
    {},
    'C:\\Program Files\\BiO\\BiO.exe',
    existsBundledOnly,
  )
  assert.equal(windows.ok, true)
  if (windows.ok) {
    assert.equal(windows.command, 'C:\\Program Files\\BiO\\BiO.exe')
    assert.equal(windows.shell, false)
    assert.equal(windows.env?.['ELECTRON_RUN_AS_NODE'], '1')
    assert.deepEqual(windows.args.slice(0, 1), [bundledCli])
  }

  const mac = resolveNpmInvocation(
    { args: ['--version'] },
    'darwin',
    {},
    '/Applications/BiO.app/Contents/MacOS/BiO',
    existsBundledOnly,
  )
  assert.equal(mac.ok, true)
  if (mac.ok) {
    assert.equal(mac.command, '/Applications/BiO.app/Contents/MacOS/BiO')
    assert.equal(mac.shell, false)
  }
})

test('随包 npm CLI 可以由当前运行时执行', async () => {
  const result = await runNpmCommand({ cwd: tmpdir(), args: ['--version'] })
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /^\d+\.\d+\.\d+/)
})

test('saveSnapshot 与 rollbackSnapshot：清理旧锁文件并在回滚时移除新生成的 package-lock.json', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-updater-snapshot-'))
  try {
    writeFileSync(join(dir, 'package.json'), '{"name":"app","version":"1.0.0"}', 'utf8')
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}', 'utf8')
    saveSnapshot(dir)

    // 下一次安装前已无 package-lock.json：saveSnapshot 必须清掉旧备份中的锁文件
    rmSync(join(dir, 'package-lock.json'))
    writeFileSync(join(dir, 'package.json'), '{"name":"app","version":"1.1.0"}', 'utf8')
    saveSnapshot(dir)

    // 模拟失败的 npm install 改写了 package.json 并新生成了 package-lock.json
    writeFileSync(join(dir, 'package.json'), '{"name":"app","version":"9.9.9"}', 'utf8')
    writeFileSync(join(dir, 'package-lock.json'), '{"corrupt":true}', 'utf8')

    assert.equal(rollbackSnapshot(dir), true)
    assert.equal(readFileSync(join(dir, 'package.json'), 'utf8'), '{"name":"app","version":"1.1.0"}')
    assert.equal(existsSync(join(dir, 'package-lock.json')), false)

    // 若快照中原本存在 package-lock.json，回滚后应恢复之
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3,"good":true}', 'utf8')
    saveSnapshot(dir)
    writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3,"good":false}', 'utf8')
    assert.equal(rollbackSnapshot(dir), true)
    assert.equal(
      readFileSync(join(dir, 'package-lock.json'), 'utf8'),
      '{"lockfileVersion":3,"good":true}',
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('checkUserPluginUpdates：跳过 drop-in 网络请求并检查 npm 插件更新', async () => {
  const fetchedUrls: string[] = []
  const scanFn: ScanUserPluginsFn = (pluginsDir) => ({
    pluginsDir,
    exists: true,
    plugins: [
      {
        manifest: { id: 'local-dropin', name: 'Local Dropin' },
        source: 'user-dropin',
        rootDir: join(pluginsDir, 'local-dropin'),
      },
      {
        manifest: { id: 'acme-beam', name: 'Acme Beam' },
        source: 'user-package',
        rootDir: join(pluginsDir, 'node_modules/@acme/beam'),
        packageName: '@acme/beam',
        version: '1.0.0',
      },
      {
        manifest: { id: 'missing-ver' },
        source: 'user-package',
        rootDir: join(pluginsDir, 'node_modules/missing-ver'),
        packageName: 'missing-ver',
      },
    ],
    errors: [{ location: join(pluginsDir, 'bad-dropin'), reason: '损坏清单' }],
  })

  const badReg = await checkUserPluginUpdates({
    pluginsDir: '/tmp/bio-plugins',
    scanUserPlugins: scanFn,
    registry: 'file:///etc/passwd',
  })
  assert.equal(badReg.ok, false)

  const res = await checkUserPluginUpdates({
    pluginsDir: '/tmp/bio-plugins',
    scanUserPlugins: scanFn,
    registry: 'https://registry.example.test/',
    fetchImpl: async (input) => {
      fetchedUrls.push(String(input))
      return new Response(JSON.stringify({ version: '2.0.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })

  assert.equal(res.ok, true)
  if (res.ok) {
    assert.deepEqual(fetchedUrls, [
      'https://registry.example.test/%40acme%2Fbeam/latest',
    ])
    assert.equal(res.errors.length, 1)
    assert.equal(res.updates.length, 3)

    const dropin = res.updates[0]!
    assert.equal(dropin.source, 'user-dropin')
    assert.equal(dropin.hasUpdate, false)
    assert.equal(dropin.latestVersion, null)

    const npmPlugin = res.updates[1]!
    assert.equal(npmPlugin.source, 'user-package')
    assert.equal(npmPlugin.currentVersion, '1.0.0')
    assert.equal(npmPlugin.latestVersion, '2.0.0')
    assert.equal(npmPlugin.hasUpdate, true)
    assert.equal(npmPlugin.isBreaking, true)

    const missingVer = res.updates[2]!
    assert.equal(missingVer.hasUpdate, false)
    assert.match(missingVer.error ?? '', /缺少合法的/)
  }
})

test('user-plugins-manager：allowLocalPath=false 禁止本地目录安装并支持进度回调', async (t) => {
  // 假 npm 是 POSIX shebang 脚本；Windows 上 execFile 会 EFTYPE（生产走 npm.cmd + shell）。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_NPM_SKIP); return }
  const root = mkdtempSync(join(tmpdir(), 'bio-updater-upm-'))
  const pluginsDir = join(root, 'plugins')
  const localDir = join(root, 'local-dropin')
  mkdirSync(localDir, { recursive: true })
  writeFileSync(join(localDir, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(localDir, 'bio.plugin.json'),
    JSON.stringify({ id: 'local-dropin', entry: './index.js' }),
    'utf8',
  )

  const fakeNpm = join(root, 'fake-npm.mjs')
  writeFileSync(
    fakeNpm,
    `#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const cmd = args[0]
const prefix = args[args.indexOf('--prefix') + 1]
const pkgFile = join(prefix, 'package.json')
const rootPkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
rootPkg.dependencies = rootPkg.dependencies ?? {}

if (cmd === 'install') {
  const spec = args[args.length - 1]
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  const name = at === -1 ? spec : spec.slice(0, at)
  const ver = at === -1 ? '1.0.0' : spec.slice(at + 1)
  rootPkg.dependencies[name] = '^' + ver
  writeFileSync(pkgFile, JSON.stringify(rootPkg, null, 2))
  const pkgDir = join(prefix, 'node_modules', ...name.split('/'))
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'index.js'), 'export function apply() {}\\n')
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name,
    version: ver,
    main: './index.js',
    bioPlugin: { id: 'demo-ext', name: 'Demo Ext' },
  }))
  process.exit(0)
}
if (cmd === 'update') {
  const name = args[args.length - 1]
  const pkgPath = join(prefix, 'node_modules', ...name.split('/'), 'package.json')
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
    pkg.version = '1.2.0'
    writeFileSync(pkgPath, JSON.stringify(pkg))
  }
  process.exit(0)
}
if (cmd === 'uninstall') {
  const name = args[args.length - 1]
  delete rootPkg.dependencies[name]
  writeFileSync(pkgFile, JSON.stringify(rootPkg, null, 2))
  rmSync(join(prefix, 'node_modules', ...name.split('/')), { recursive: true, force: true })
  process.exit(0)
}
process.exit(1)
`,
    'utf8',
  )
  chmodSync(fakeNpm, 0o755)

  const simpleScan: ScanUserPluginsFn = (dir) => {
    const nm = join(dir, 'node_modules', 'demo-plugin', 'package.json')
    if (!existsSync(nm)) {
      return { pluginsDir: dir, exists: existsSync(dir), plugins: [], errors: [] }
    }
    const pkg = JSON.parse(readFileSync(nm, 'utf8')) as {
      name: string
      version: string
      bioPlugin: { id: string; name: string }
    }
    return {
      pluginsDir: dir,
      exists: true,
      plugins: [
        {
          manifest: { id: pkg.bioPlugin.id, name: pkg.bioPlugin.name },
          source: 'user-package',
          rootDir: join(dir, 'node_modules', 'demo-plugin'),
          packageName: pkg.name,
          version: pkg.version,
        },
      ],
      errors: [],
    }
  }

  try {
    // 1. allowLocalPath=false 严禁本地路径
    const localBlocked = await installUserPlugin(localDir, {
      pluginsDir,
      scanUserPlugins: simpleScan,
      allowLocalPath: false,
      npmBin: fakeNpm,
    })
    assert.equal(localBlocked.ok, false)
    assert.match(localBlocked.message, /不允许通过本地路径安装/)

    // 2. isSafePluginIdentifier 校验
    assert.equal(isSafePluginIdentifier('demo-ext'), true)
    assert.equal(isSafePluginIdentifier('@acme/demo'), true)
    assert.equal(isSafePluginIdentifier('../escape'), false)
    assert.equal(isSafePluginIdentifier('foo/bar'), false)
    assert.equal(isSafePluginIdentifier('-flag'), false)
    assert.equal(isSafePluginIdentifier('has space'), false)

    // 3. npm 安装 + 进度回调
    const installStages: string[] = []
    const installed = await installUserPlugin('demo-plugin@1.0.0', {
      pluginsDir,
      scanUserPlugins: simpleScan,
      allowLocalPath: false,
      npmBin: fakeNpm,
      onProgress: (stage) => installStages.push(stage),
    })
    assert.equal(installed.ok, true, installed.message)
    assert.deepEqual(installStages, ['backup', 'install', 'verify', 'done'])

    // 4. 更新 + 进度回调
    const updateStages: string[] = []
    const updated = await updateUserPlugins({
      pluginsDir,
      scanUserPlugins: simpleScan,
      target: 'demo-ext',
      npmBin: fakeNpm,
      onProgress: (stage) => updateStages.push(stage),
    })
    assert.equal(updated.ok, true, updated.message)
    assert.deepEqual(updateStages, ['backup', 'update', 'verify', 'done'])
    assert.deepEqual(updated.updatedPackages, ['demo-plugin'])

    // 5. 移除
    const removed = await removeUserPlugin('demo-ext', {
      pluginsDir,
      scanUserPlugins: simpleScan,
      npmBin: fakeNpm,
    })
    assert.equal(removed.ok, true, removed.message)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('user-plugins-manager：官方 Bundle npm 源失败时回退官方 registry', async (t) => {
  if (process.platform === 'win32') {
    t.skip(POSIX_FAKE_NPM_SKIP)
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'bio-updater-registry-fallback-'))
  const pluginsDir = join(root, 'plugins')
  mkdirSync(pluginsDir, { recursive: true })
  const logPath = join(root, 'npm-runs.jsonl')
  const fakeNpm = join(root, 'fake-registry-npm.mjs')
  writeFileSync(
    fakeNpm,
    `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const logPath = ${JSON.stringify(logPath)}
const args = process.argv.slice(2)
appendFileSync(logPath, JSON.stringify(args) + '\\n')

const registryAt = args.indexOf('--registry')
const registry = registryAt >= 0 ? args[registryAt + 1] : ''
if (registry !== 'https://registry.npmjs.org') {
  process.stderr.write(
    'npm error code E404\\n' +
      'npm error 404 Not Found - GET https://cdn.npmmirror.com/packages/%40building-in-one/draft-wasm/0.1.0/draft-wasm-0.1.0.tgz\\n',
  )
  process.exit(1)
}

const prefix = args[args.indexOf('--prefix') + 1]
const pkgFile = join(prefix, 'package.json')
const rootPkg = existsSync(pkgFile)
  ? JSON.parse(readFileSync(pkgFile, 'utf8'))
  : { dependencies: {} }
rootPkg.dependencies = rootPkg.dependencies ?? {}
const cmd = args[0]
if (cmd === 'install') {
  const spec = args[args.length - 1]
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  const name = at === -1 ? spec : spec.slice(0, at)
  const version = at === -1 ? '1.0.0' : spec.slice(at + 1)
  rootPkg.dependencies[name] = '^' + version
  writeFileSync(pkgFile, JSON.stringify(rootPkg, null, 2))
  const pkgDir = join(prefix, 'node_modules', ...name.split('/'))
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name, version }))
  process.exit(0)
}
if (cmd === 'update') {
  const name = args[args.length - 1]
  const pkgFile2 = join(prefix, 'node_modules', ...name.split('/'), 'package.json')
  const pkg = JSON.parse(readFileSync(pkgFile2, 'utf8'))
  pkg.version = '0.1.5'
  writeFileSync(pkgFile2, JSON.stringify(pkg))
  process.exit(0)
}
process.exit(1)
`,
    'utf8',
  )
  chmodSync(fakeNpm, 0o755)

  const scan: ScanUserPluginsFn = (dir) => {
    const pkgFile = join(
      dir,
      'node_modules',
      '@building-in-one',
      'bio-bundle-struct',
      'package.json',
    )
    if (!existsSync(pkgFile)) {
      return { pluginsDir: dir, exists: existsSync(dir), plugins: [], errors: [] }
    }
    const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { name: string; version: string }
    return {
      pluginsDir: dir,
      exists: true,
      plugins: [
        {
          manifest: { id: 'struct', name: '结构设计' },
          source: 'user-package',
          rootDir: dirname(pkgFile),
          packageName: pkg.name,
          version: pkg.version,
        },
      ],
      errors: [],
    }
  }

  try {
    const progress: string[] = []
    const installed = await installUserPlugin('@building-in-one/bio-bundle-struct@0.1.4', {
      pluginsDir,
      scanUserPlugins: scan,
      allowLocalPath: false,
      npmBin: fakeNpm,
      onProgress: (stage, detail) => progress.push(`${stage}:${detail}`),
    })
    assert.equal(installed.ok, true, installed.message)
    assert.ok(
      progress.some((entry) => entry.includes('改用官方 npm 源重试')),
      `安装应提示已切换官方源：${JSON.stringify(progress)}`,
    )

    const updated = await updateUserPlugins({
      pluginsDir,
      scanUserPlugins: scan,
      target: 'struct',
      npmBin: fakeNpm,
    })
    assert.equal(updated.ok, true, updated.message)
    assert.deepEqual(updated.updatedPackages, ['@building-in-one/bio-bundle-struct'])

    // 非官方目标不能绕过用户自己的 registry 去访问公网 npmjs。
    const nonOfficial = await installUserPlugin('demo-plugin@1.0.0', {
      pluginsDir,
      scanUserPlugins: scan,
      allowLocalPath: false,
      npmBin: fakeNpm,
    })
    assert.equal(nonOfficial.ok, false)

    const runs = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[])
    assert.equal(runs.length, 5, '安装回退 2 次 + 更新回退 2 次 + 非官方目标 1 次')
    assert.equal(runs[0]?.includes('--registry'), false, '安装先走用户当前 registry')
    assert.deepEqual(
      runs[1]?.slice(runs[1]!.indexOf('--registry'), runs[1]!.indexOf('--registry') + 2),
      ['--registry', 'https://registry.npmjs.org'],
      '安装失败后改用官方 registry',
    )
    assert.equal(runs[2]?.includes('--registry'), false, '更新先走用户当前 registry')
    assert.deepEqual(
      runs[3]?.slice(runs[3]!.indexOf('--registry'), runs[3]!.indexOf('--registry') + 2),
      ['--registry', 'https://registry.npmjs.org'],
      '更新失败后改用官方 registry',
    )
    assert.equal(runs[4]?.includes('--registry'), false, '非官方目标不追加官方源重试')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
