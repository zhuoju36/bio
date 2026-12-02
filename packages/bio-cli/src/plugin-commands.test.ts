import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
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

test('npm 插件安装校验、无效包回滚与 update / remove 受控执行', async () => {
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
