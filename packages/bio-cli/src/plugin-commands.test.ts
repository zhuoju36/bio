import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  formatPluginHelpText,
  installUserPlugin,
  parsePluginArgs,
  removeUserPlugin,
  runPluginCommand,
  updateUserPlugins,
} from './plugin-commands.ts'

/** 假 npm 是 POSIX shebang 脚本：Windows 需要真实 npm.cmd + shell，无法直接 spawn。 */
const POSIX_FAKE_NPM_SKIP = '需要 POSIX 可执行假 npm（Windows 需真实 npm.cmd）'

test('parsePluginArgs：解析 list / install / update / remove 及选项校验', () => {
  assert.equal(parsePluginArgs([]).ok, true)
  const help = parsePluginArgs(['--help'])
  assert.equal(help.ok, true)
  if (help.ok) assert.equal(help.args.showHelp, true)

  const list = parsePluginArgs(['ls', '--plugins-dir', '/tmp/p', '--json'])
  assert.equal(list.ok, true)
  if (list.ok) {
    assert.equal(list.args.action, 'list')
    assert.equal(list.args.pluginsDir, '/tmp/p')
    assert.equal(list.args.json, true)
  }

  const install = parsePluginArgs([
    'install',
    '@acme/bio-plugin-beam@1.0.0',
    '--registry=https://registry.npmmirror.com',
  ])
  assert.equal(install.ok, true)
  if (install.ok) {
    assert.equal(install.args.action, 'install')
    assert.equal(install.args.target, '@acme/bio-plugin-beam@1.0.0')
    assert.equal(install.args.registry, 'https://registry.npmmirror.com')
  }

  assert.equal(parsePluginArgs(['install']).ok, false)
  assert.equal(parsePluginArgs(['remove']).ok, false)
  assert.equal(parsePluginArgs(['unknown']).ok, false)
  assert.equal(parsePluginArgs(['install', 'foo', '--registry', 'file:///etc/passwd']).ok, false)
  assert.equal(parsePluginArgs(['list', '--plugins-dir', '']).ok, false)
  assert.equal(parsePluginArgs(['list', '--plugins-dir', '   ']).ok, false)
  assert.equal(parsePluginArgs(['install', 'foo', '--registry', '   ']).ok, false)
  assert.match(formatPluginHelpText('0.1.0'), /bio plugin install/)
})

test('本地解包插件：install / list --json / remove 闭环且冲突时阻止覆盖', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-dropin-'))
  const pluginsDir = join(root, 'plugins')
  const sourceDir = join(root, 'src-dropin')
  mkdirSync(sourceDir, { recursive: true })
  writeFileSync(join(sourceDir, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(sourceDir, 'bio.plugin.json'),
    JSON.stringify({ id: 'hello-ext', name: 'Hello Ext', entry: './index.js' }),
    'utf8',
  )

  try {
    const installed = await installUserPlugin(sourceDir, { pluginsDir })
    assert.equal(installed.ok, true, installed.message)
    assert.equal(installed.plugin?.manifest.id, 'hello-ext')
    assert.ok(existsSync(join(pluginsDir, 'hello-ext', 'bio.plugin.json')))

    const dup = await installUserPlugin(sourceDir, { pluginsDir })
    assert.equal(dup.ok, false)
    assert.match(dup.message, /已存在/)

    const lines: string[] = []
    const exitCode = await runPluginCommand(['list', '--json'], '0.1.0', {
      pluginsDir,
      out: (text) => lines.push(text),
    })
    assert.equal(exitCode, 0)
    const listed = JSON.parse(lines.join('\n')) as { plugins: { manifest: { id: string } }[] }
    assert.deepEqual(
      listed.plugins.map((p) => p.manifest.id),
      ['hello-ext'],
    )

    const removed = await removeUserPlugin('hello-ext', { pluginsDir })
    assert.equal(removed.ok, true, removed.message)
    assert.equal(existsSync(join(pluginsDir, 'hello-ext')), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('移除软链型外部插件时仅删除软链，不删源目录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-symlink-rm-'))
  const pluginsDir = join(root, 'plugins')
  const devRepo = join(root, 'dev-repo')
  mkdirSync(pluginsDir, { recursive: true })
  mkdirSync(devRepo, { recursive: true })
  writeFileSync(join(devRepo, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(devRepo, 'bio.plugin.json'),
    JSON.stringify({ id: 'dev-ext', entry: './index.js' }),
    'utf8',
  )
  symlinkSync(devRepo, join(pluginsDir, 'dev-link'))

  try {
    const res = await removeUserPlugin('dev-ext', { pluginsDir })
    assert.equal(res.ok, true, res.message)
    assert.equal(existsSync(join(pluginsDir, 'dev-link')), false)
    assert.equal(existsSync(join(devRepo, 'bio.plugin.json')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('npm 插件安装校验、无效包回滚与 update / remove 受控执行', async (t) => {
  // 假 npm 是 POSIX shebang 脚本；Windows 上 execFile 会 EFTYPE（生产走 npm.cmd + shell）。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_NPM_SKIP); return }
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-npm-'))
  const pluginsDir = join(root, 'plugins')
  const fakeNpm = join(root, 'fake-npm.mjs')
  writeFileSync(
    fakeNpm,
    `#!/usr/bin/env node
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const cmd = args[0]
const prefixIdx = args.indexOf('--prefix')
const prefix = prefixIdx >= 0 ? args[prefixIdx + 1] : process.cwd()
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
  if (name === 'not-a-bio-plugin') {
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name, version: ver }))
  } else {
    writeFileSync(join(pkgDir, 'index.js'), 'export function apply() {}\\n')
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
      name,
      version: ver,
      type: 'module',
      main: './index.js',
      bioPlugin: { id: 'acme-beam', name: 'Acme Beam' },
    }))
  }
  process.exit(0)
}
if (cmd === 'update') {
  const target = args[args.length - 1]
  const pkgDir = join(prefix, 'node_modules', ...target.split('/'))
  if (existsSync(join(pkgDir, 'package.json'))) {
    const p = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
    p.version = '1.1.0'
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify(p))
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

  try {
    // 非法的 npm spec 被直接拒绝
    const rejected = await installUserPlugin('--registry=http://evil', { pluginsDir, npmBin: fakeNpm })
    assert.equal(rejected.ok, false)

    // 有效包但缺少 bioPlugin 清单应自动卸载并回滚快照
    const nonPlugin = await installUserPlugin('not-a-bio-plugin@1.0.0', { pluginsDir, npmBin: fakeNpm })
    assert.equal(nonPlugin.ok, false)
    assert.equal(nonPlugin.rolledBack, true)
    assert.match(nonPlugin.message, /已回滚/)
    assert.equal(existsSync(join(pluginsDir, 'node_modules', 'not-a-bio-plugin')), false)

    // 合法 BiO 插件安装成功
    const ok = await installUserPlugin('@acme/bio-plugin-beam@1.0.0', { pluginsDir, npmBin: fakeNpm })
    assert.equal(ok.ok, true, ok.message)
    assert.equal(ok.plugin?.manifest.id, 'acme-beam')
    assert.equal(ok.plugin?.version, '1.0.0')

    // 更新成功并更新版本
    const updated = await updateUserPlugins({ pluginsDir, target: 'acme-beam', npmBin: fakeNpm })
    assert.equal(updated.ok, true, updated.message)
    assert.equal(updated.plugins?.[0]?.version, '1.1.0')

    // 通过 id 卸载成功
    const removed = await removeUserPlugin('acme-beam', { pluginsDir, npmBin: fakeNpm })
    assert.equal(removed.ok, true, removed.message)
    const rootPkgAfter = JSON.parse(readFileSync(join(pluginsDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    assert.deepEqual(rootPkgAfter.dependencies, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('installUserPlugin / updateUserPlugins：校验本地 package.json#name、依赖键名并处理 cpSync 异常', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-guards-'))
  const pluginsDir = join(root, 'plugins')
  mkdirSync(pluginsDir, { recursive: true })
  const spyLog = join(root, 'npm-calls.log')
  const spyNpm = join(root, 'spy-npm.mjs')
  writeFileSync(
    spyNpm,
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(spyLog)}, JSON.stringify(process.argv.slice(2)) + '\\n')
process.exit(0)
`,
    'utf8',
  )
  chmodSync(spyNpm, 0o755)

  try {
    // 1. 本地目录 package.json#name 非法时应在调用 npm 前被拦截
    const evilLocal = join(root, 'evil-local-pkg')
    mkdirSync(evilLocal, { recursive: true })
    writeFileSync(join(evilLocal, 'index.js'), 'export function apply() {}\n', 'utf8')
    writeFileSync(
      join(evilLocal, 'package.json'),
      JSON.stringify({ name: '--evil-flag', version: '1.0.0', bioPlugin: { id: 'evil' } }),
      'utf8',
    )
    const badPkgRes = await installUserPlugin(evilLocal, { pluginsDir, npmBin: spyNpm })
    assert.equal(badPkgRes.ok, false)
    assert.match(badPkgRes.message, /包名非法/)
    assert.equal(existsSync(spyLog), false)

    // 2. pluginsDir/package.json#dependencies 中混入非法包名时不得传给 npm
    writeFileSync(
      join(pluginsDir, 'package.json'),
      JSON.stringify({
        name: 'bio-user-plugins',
        private: true,
        dependencies: { '--malicious': '^1.0.0', 'bad;cmd': '^1.0.0' },
      }),
      'utf8',
    )
    const updRes = await updateUserPlugins({ pluginsDir, npmBin: spyNpm })
    assert.equal(updRes.ok, true)
    assert.equal(existsSync(spyLog), false)

    // 3. dropin 目录内含断链导致 cpSync(dereference: true) 失败时应返回 { ok: false } 且清理 staging
    const brokenDropin = join(root, 'broken-cp-dropin')
    mkdirSync(brokenDropin, { recursive: true })
    writeFileSync(join(brokenDropin, 'index.js'), 'export function apply() {}\n', 'utf8')
    writeFileSync(
      join(brokenDropin, 'bio.plugin.json'),
      JSON.stringify({ id: 'broken-cp', entry: './index.js' }),
      'utf8',
    )
    symlinkSync(join(root, 'does-not-exist-target'), join(brokenDropin, 'dangling-link'))

    const cpErrRes = await installUserPlugin(brokenDropin, { pluginsDir })
    assert.equal(cpErrRes.ok, false)
    assert.match(cpErrRes.message, /复制本地插件目录失败/)
    assert.equal(
      readdirSync(pluginsDir).some((name) => name.startsWith('.bio-staging-')),
      false,
    )

    // 4. dropin 目录含越界符号链接时同样应拒绝并清理 staging
    const escapingDropin = join(root, 'escaping-dropin')
    const outsideTarget = join(root, 'outside-secret.txt')
    writeFileSync(outsideTarget, 'secret', 'utf8')
    mkdirSync(escapingDropin, { recursive: true })
    writeFileSync(join(escapingDropin, 'index.js'), 'export function apply() {}\n', 'utf8')
    writeFileSync(
      join(escapingDropin, 'bio.plugin.json'),
      JSON.stringify({ id: 'escaping-cp', entry: './index.js' }),
      'utf8',
    )
    symlinkSync(outsideTarget, join(escapingDropin, 'leak.txt'))
    const escapingRes = await installUserPlugin(escapingDropin, { pluginsDir })
    assert.equal(escapingRes.ok, false)
    assert.match(escapingRes.message, /复制本地插件目录失败/)
    assert.equal(
      readdirSync(pluginsDir).some((name) => name.startsWith('.bio-staging-')),
      false,
    )

    // 5. registry 为空字符串时必须显式校验失败而非静默忽略
    const emptyRegInstall = await installUserPlugin('valid-pkg@1.0.0', {
      pluginsDir,
      registry: '',
      npmBin: spyNpm,
    })
    assert.equal(emptyRegInstall.ok, false)
    assert.match(emptyRegInstall.message, /非法 registry 地址/)
    const emptyRegUpdate = await updateUserPlugins({
      pluginsDir,
      registry: '',
      npmBin: spyNpm,
    })
    assert.equal(emptyRegUpdate.ok, false)
    assert.match(emptyRegUpdate.message, /非法 registry 地址/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('verifyPostInstall：本地软链插件错误定位与后装重名 id 冲突回滚', async (t) => {
  // 假 npm 是 POSIX shebang 脚本；Windows 上 execFile 会 EFTYPE（生产走 npm.cmd + shell）。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_NPM_SKIP); return }
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-verify-'))
  const pluginsDir = join(root, 'plugins')
  const localBadPkg = join(root, 'local-bad-sdk')
  mkdirSync(localBadPkg, { recursive: true })
  writeFileSync(join(localBadPkg, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(localBadPkg, 'package.json'),
    JSON.stringify({
      name: '@acme/local-bad-sdk',
      version: '1.0.0',
      main: './index.js',
      bioPlugin: { id: 'local-bad', sdkRange: '^99.0.0' },
    }),
    'utf8',
  )

  const fakeNpm = join(root, 'fake-npm.mjs')
  writeFileSync(
    fakeNpm,
    `#!/usr/bin/env node
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const args = process.argv.slice(2)
const cmd = args[0]
const prefix = args[args.indexOf('--prefix') + 1]
const pkgFile = join(prefix, 'package.json')
const rootPkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
rootPkg.dependencies = rootPkg.dependencies ?? {}

if (cmd === 'install') {
  const target = args[args.length - 1]
  if (target.startsWith('/')) {
    const localPkg = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
    rootPkg.dependencies[localPkg.name] = 'file:' + target
    writeFileSync(pkgFile, JSON.stringify(rootPkg, null, 2))
    const linkDest = join(prefix, 'node_modules', ...localPkg.name.split('/'))
    mkdirSync(dirname(linkDest), { recursive: true })
    symlinkSync(target, linkDest)
    process.exit(0)
  }
  const at = target.startsWith('@') ? target.indexOf('@', 1) : target.indexOf('@')
  const name = at === -1 ? target : target.slice(0, at)
  const ver = at === -1 ? '1.0.0' : target.slice(at + 1)
  rootPkg.dependencies[name] = '^' + ver
  writeFileSync(pkgFile, JSON.stringify(rootPkg, null, 2))
  const pkgDir = join(prefix, 'node_modules', ...name.split('/'))
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(join(pkgDir, 'index.js'), 'export function apply() {}\\n')
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name,
    version: ver,
    main: './index.js',
    bioPlugin: { id: 'shared-id' },
  }))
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

  try {
    // 1. 软链本地包 sdkRange 不兼容时应准确匹配 scan.errors 并回滚
    const badLocal = await installUserPlugin(localBadPkg, { pluginsDir, npmBin: fakeNpm })
    assert.equal(badLocal.ok, false)
    assert.equal(badLocal.rolledBack, true)
    assert.match(badLocal.message, /契约版本|不满足/)
    assert.equal(existsSync(join(pluginsDir, 'node_modules', '@acme', 'local-bad-sdk')), false)

    // 2. 先安装 zzz-first（id=shared-id），再安装字母序更靠前的 aaa-dup（id=shared-id）：
    //    不允许因为 aaa-dup 排在前面而错误放行并把 zzz-first 挤进 scan.errors
    const first = await installUserPlugin('zzz-first@1.0.0', { pluginsDir, npmBin: fakeNpm })
    assert.equal(first.ok, true, first.message)

    const dup = await installUserPlugin('aaa-dup@1.0.0', { pluginsDir, npmBin: fakeNpm })
    assert.equal(dup.ok, false)
    assert.equal(dup.rolledBack, true)
    assert.match(dup.message, /重复|冲突/)
    assert.equal(existsSync(join(pluginsDir, 'node_modules', 'aaa-dup')), false)
    assert.equal(existsSync(join(pluginsDir, 'node_modules', 'zzz-first')), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('removeUserPlugin（含异常插件）与 update 异常透传（JSON 与文本输出）', async (t) => {
  // 假 npm 是 POSIX shebang 脚本；Windows 上 execFile 会 EFTYPE（生产走 npm.cmd + shell）。
  if (process.platform === 'win32') { t.skip(POSIX_FAKE_NPM_SKIP); return }
  const root = mkdtempSync(join(tmpdir(), 'bio-cli-errors-'))
  const pluginsDir = join(root, 'plugins')
  mkdirSync(pluginsDir, { recursive: true })

  // 1. 不兼容 sdkRange 的 drop-in（在 scan.errors 中有 id）
  const badSdkDropin = join(pluginsDir, 'future-dropin')
  mkdirSync(badSdkDropin, { recursive: true })
  writeFileSync(join(badSdkDropin, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(badSdkDropin, 'bio.plugin.json'),
    JSON.stringify({ id: 'future-id', entry: './index.js', sdkRange: '^99.0.0' }),
    'utf8',
  )

  // 2. 损坏 JSON 的 drop-in（无 id，仅可按目录名删除）
  const corruptDropin = join(pluginsDir, 'corrupt-dropin')
  mkdirSync(corruptDropin, { recursive: true })
  writeFileSync(join(corruptDropin, 'bio.plugin.json'), '{ invalid json', 'utf8')

  // 3. node_modules 中坏清单包（可按 id 或包名删除）
  const badPkgDir = join(pluginsDir, 'node_modules', '@acme', 'broken-pkg')
  mkdirSync(badPkgDir, { recursive: true })
  writeFileSync(join(badPkgDir, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(badPkgDir, 'package.json'),
    JSON.stringify({
      name: '@acme/broken-pkg',
      version: '1.0.0',
      main: './index.js',
      bioPlugin: { id: 'broken-pkg-id', sdkRange: '^99.0.0' },
    }),
    'utf8',
  )

  // 4. 正常 npm 插件，update 后变成不兼容版本
  const goodPkgDir = join(pluginsDir, 'node_modules', 'good-ext')
  mkdirSync(goodPkgDir, { recursive: true })
  writeFileSync(join(goodPkgDir, 'index.js'), 'export function apply() {}\n', 'utf8')
  writeFileSync(
    join(goodPkgDir, 'package.json'),
    JSON.stringify({
      name: 'good-ext',
      version: '1.0.0',
      main: './index.js',
      bioPlugin: { id: 'good-ext-id' },
    }),
    'utf8',
  )
  writeFileSync(
    join(pluginsDir, 'package.json'),
    JSON.stringify({
      name: 'bio-user-plugins',
      private: true,
      dependencies: { 'good-ext': '^1.0.0' },
    }),
    'utf8',
  )

  const fakeNpm = join(root, 'fake-npm-update.mjs')
  writeFileSync(
    fakeNpm,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const cmd = args[0]
const prefix = args[args.indexOf('--prefix') + 1]
if (cmd === 'update') {
  const pkgPath = join(prefix, 'node_modules', 'good-ext', 'package.json')
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
  pkg.version = '2.0.0'
  pkg.bioPlugin.sdkRange = '^99.0.0'
  writeFileSync(pkgPath, JSON.stringify(pkg))
  process.exit(0)
}
process.exit(1)
`,
    'utf8',
  )
  chmodSync(fakeNpm, 0o755)

  try {
    // 删除异常插件（按 id、目录名、scoped 包名）
    const rmById = await removeUserPlugin('future-id', { pluginsDir })
    assert.equal(rmById.ok, true, rmById.message)
    assert.equal(existsSync(badSdkDropin), false)

    const rmByDir = await removeUserPlugin('corrupt-dropin', { pluginsDir })
    assert.equal(rmByDir.ok, true, rmByDir.message)
    assert.equal(existsSync(corruptDropin), false)

    const rmByBrokenPkg = await removeUserPlugin('@acme/broken-pkg', { pluginsDir })
    assert.equal(rmByBrokenPkg.ok, true, rmByBrokenPkg.message)
    assert.equal(existsSync(badPkgDir), false)

    // 放回一个无关异常插件以测试 update 同时在 JSON 和人类输出中透传 errors
    mkdirSync(corruptDropin, { recursive: true })
    writeFileSync(join(corruptDropin, 'bio.plugin.json'), '{ bad', 'utf8')

    // update 后目标插件变成不兼容版本：JSON 与人类输出都应透传 errors 并返回 exit=1
    const jsonOut: string[] = []
    const jsonCode = await runPluginCommand(['update', 'good-ext', '--json'], '0.1.0', {
      pluginsDir,
      npmBin: fakeNpm,
      out: (t) => jsonOut.push(t),
    })
    assert.equal(jsonCode, 1)
    const parsedJson = JSON.parse(jsonOut.join('\n')) as {
      ok: boolean
      errors: { location: string; reason: string }[]
    }
    assert.equal(parsedJson.ok, false)
    assert.equal(parsedJson.errors.length, 2)

    // 目标未找到且目录存在异常插件时也透传 scan.errors
    const missingTarget = await updateUserPlugins({
      pluginsDir,
      target: 'does-not-exist',
      npmBin: fakeNpm,
    })
    assert.equal(missingTarget.ok, false)
    assert.equal(missingTarget.errors?.length, 2)

    // 重置 good-ext 为兼容的 1.0.0，再测人类文本输出透传 errors
    writeFileSync(
      join(goodPkgDir, 'package.json'),
      JSON.stringify({
        name: 'good-ext',
        version: '1.0.0',
        main: './index.js',
        bioPlugin: { id: 'good-ext-id' },
      }),
      'utf8',
    )

    const humanOut: string[] = []
    const humanErr: string[] = []
    const humanCode = await runPluginCommand(['update', 'good-ext'], '0.1.0', {
      pluginsDir,
      npmBin: fakeNpm,
      out: (t) => humanOut.push(t),
      err: (t) => humanErr.push(t),
    })
    assert.equal(humanCode, 1)
    assert.ok(humanErr.some((line) => /异常插件/.test(line)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
