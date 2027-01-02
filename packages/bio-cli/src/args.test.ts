import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DEFAULT_CLI_PORT,
  DEFAULT_CLI_PROFILE,
  SUPPORTED_PROFILES,
  formatHelpText,
  parseCliArgs,
} from './args.ts'

test('默认参数启动三维建模工作台 modeling 与端口 5199', () => {
  const res = parseCliArgs([], {})
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.args.profile, DEFAULT_CLI_PROFILE)
  assert.equal(res.args.profile, 'modeling')
  assert.equal(res.args.port, DEFAULT_CLI_PORT)
  assert.equal(res.args.openBrowser, true)
  assert.equal(res.args.autoInstall, true)
  assert.equal(res.args.dataDir, undefined)
})

test('--no-auto-install 与 BIO_NO_AUTO_INSTALL 禁用首次自动安装', () => {
  const fromFlag = parseCliArgs(['--no-auto-install'], {})
  assert.equal(fromFlag.ok, true)
  if (fromFlag.ok) assert.equal(fromFlag.args.autoInstall, false)

  const fromEnv = parseCliArgs([], { BIO_NO_AUTO_INSTALL: '1' })
  assert.equal(fromEnv.ok, true)
  if (fromEnv.ok) assert.equal(fromEnv.args.autoInstall, false)

  const override = parseCliArgs(['--auto-install'], { BIO_NO_AUTO_INSTALL: '1' })
  assert.equal(override.ok, true)
  if (override.ok) assert.equal(override.args.autoInstall, true)
})

test('支持环境变量与 CLI 参数覆盖，且 CLI 参数优先级高于环境变量', () => {
  const res = parseCliArgs(
    ['--profile', 'struct', '--port=5201', '--data-dir', '/tmp/bio-test', '--no-open'],
    { BIO_PROFILE: 'cad-only', PORT: '5199', DATA_DIR: '/tmp/other' },
  )
  assert.equal(res.ok, true)
  if (!res.ok) return
  assert.equal(res.args.profile, 'struct')
  assert.equal(res.args.port, 5201)
  assert.equal(res.args.dataDir, '/tmp/bio-test')
  assert.equal(res.args.openBrowser, false)
})

test('非法端口与未知参数返回显式错误', () => {
  const badPort = parseCliArgs(['--port', '70000'], {})
  assert.equal(badPort.ok, false)

  const unknown = parseCliArgs(['--unknown-flag'], {})
  assert.equal(unknown.ok, false)

  const missingVal = parseCliArgs(['--profile'], {})
  assert.equal(missingVal.ok, false)
  if (!missingVal.ok) assert.match(missingVal.error, /缺少配置 id/)
})

test('帮助文本包含默认配置 modeling 与 headless 选项', () => {
  const help = formatHelpText('0.1.0')
  assert.match(help, /modeling/)
  assert.match(help, /\bpv\b/)
  assert.ok(SUPPORTED_PROFILES.includes('pv'))
  assert.match(help, /--no-open/)
  assert.match(help, /--no-auto-install/)
  assert.match(help, /--headless/)
  assert.match(help, /--confirm-policy/)

  const pvProfile = parseCliArgs(['--profile', 'pv'], {})
  assert.equal(pvProfile.ok, true)
  if (pvProfile.ok) assert.equal(pvProfile.args.profile, 'pv')
})

test('bio serve --headless：自动关闭打开浏览器，解析策略参数并校验非回环 Token', () => {
  const local = parseCliArgs(['serve', '--headless', '--profile', 'struct', '--allow-solve'], {})
  assert.equal(local.ok, true)
  if (!local.ok) return
  assert.equal(local.args.headless, true)
  assert.equal(local.args.openBrowser, false, 'headless 必须始终禁止自动打开浏览器')
  assert.equal(local.args.profile, 'struct')
  assert.equal(local.args.host, '127.0.0.1')
  assert.equal(local.args.allowSolve, true)
  assert.equal(local.args.confirmPolicy, 'require')
  assert.equal(local.args.allowProfileSwitch, true)
  assert.equal(local.args.allowBundleManage, false)

  // 非回环 host 无 token 直接拒绝。
  const missingToken = parseCliArgs(['serve', '--headless', '--host', '0.0.0.0'], {})
  assert.equal(missingToken.ok, false)

  // 完整策略参数覆盖。
  const full = parseCliArgs(
    [
      'serve',
      '--headless',
      '--host=0.0.0.0',
      '--token',
      'my-secret',
      '--workspace-root',
      '/tmp/bio-ws',
      '--confirm-policy=reversible-auto',
      '--no-profile-switch',
      '--allow-bundle-manage',
    ],
    {},
  )
  assert.equal(full.ok, true)
  if (!full.ok) return
  assert.equal(full.args.host, '0.0.0.0')
  assert.equal(full.args.token, 'my-secret')
  assert.equal(full.args.workspaceRoot, '/tmp/bio-ws')
  assert.equal(full.args.confirmPolicy, 'reversible-auto')
  assert.equal(full.args.allowProfileSwitch, false)
  assert.equal(full.args.allowBundleManage, true)

  // 非法 confirm-policy 报错。
  const badPolicy = parseCliArgs(['--headless', '--confirm-policy', 'invalid'], {})
  assert.equal(badPolicy.ok, false)
})
