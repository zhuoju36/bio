import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { scanUserPlugins, type DiscoveredUserPlugin } from '@building-in-one/bio-host'
import { UserPluginManagerController } from './user-plugin-controller.ts'

function writeFakeNpm(root: string): string {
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
  if (name === 'not-a-plugin') {
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name, version: ver }))
  } else {
    writeFileSync(join(pkgDir, 'index.js'), 'export function apply() {}\\n')
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
      name,
      version: ver,
      type: 'module',
      main: './index.js',
      bioPlugin: { id: 'ext-beam', name: 'Ext Beam' },
    }))
  }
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
  return fakeNpm
}

test('UserPluginManagerController：守卫（system-busy / unsaved-changes / plugin-op-in-progress）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-upc-guards-'))
  try {
    let busy = true
    let unsaved = false
    let releaseInstall: (() => void) | undefined
    const installGate = new Promise<void>((resolve) => {
      releaseInstall = resolve
    })

    const ctrl = new UserPluginManagerController({
      pluginsDir: root,
      isBusy: () => busy,
      hasUnsavedChanges: () => unsaved,
      installFn: async (_target, opts) => {
        await installGate
        return {
          ok: true,
          action: 'install',
          pluginsDir: opts.pluginsDir,
          message: 'ok',
        }
      },
    })

    // 1. system-busy 拦截 install / update / remove
    const busyInstall = await ctrl.installNpmPlugin({ target: 'acme-beam', confirm: true })
    assert.equal(busyInstall.ok, false)
    if (!busyInstall.ok) {
      assert.equal(busyInstall.status, 409)
      assert.equal(busyInstall.code, 'system-busy')
    }

    const busyUpdate = await ctrl.updatePlugins({ confirm: true })
    assert.equal(busyUpdate.ok, false)
    if (!busyUpdate.ok) {
      assert.equal(busyUpdate.status, 409)
      assert.equal(busyUpdate.code, 'system-busy')
    }

    const busyRemove = await ctrl.removePlugin({ id: 'acme-beam', confirm: true })
    assert.equal(busyRemove.ok, false)
    if (!busyRemove.ok) {
      assert.equal(busyRemove.status, 409)
      assert.equal(busyRemove.code, 'system-busy')
    }

    // 2. unsaved-changes 未 confirm 时拦截
    busy = false
    unsaved = true
    const unsavedInstall = await ctrl.installNpmPlugin({ target: 'acme-beam' })
    assert.equal(unsavedInstall.ok, false)
    if (!unsavedInstall.ok) {
      assert.equal(unsavedInstall.status, 409)
      assert.equal(unsavedInstall.code, 'unsaved-changes')
    }

    const unsavedRemove = await ctrl.removePlugin({ id: 'acme-beam', confirm: false })
    assert.equal(unsavedRemove.ok, false)
    if (!unsavedRemove.ok) {
      assert.equal(unsavedRemove.status, 409)
      assert.equal(unsavedRemove.code, 'unsaved-changes')
    }

    // 3. 串行锁 plugin-op-in-progress
    const firstOp = ctrl.installNpmPlugin({ target: 'acme-beam', confirm: true })
    assert.equal(ctrl.operating, true)

    const concurrentUpdate = await ctrl.updatePlugins({ confirm: true })
    assert.equal(concurrentUpdate.ok, false)
    if (!concurrentUpdate.ok) {
      assert.equal(concurrentUpdate.status, 409)
      assert.equal(concurrentUpdate.code, 'plugin-op-in-progress')
    }

    const concurrentRemove = await ctrl.removePlugin({ id: 'acme-beam', confirm: true })
    assert.equal(concurrentRemove.ok, false)
    if (!concurrentRemove.ok) {
      assert.equal(concurrentRemove.status, 409)
      assert.equal(concurrentRemove.code, 'plugin-op-in-progress')
    }

    releaseInstall!()
    const done = await firstOp
    assert.equal(done.ok, true)
    assert.equal(ctrl.operating, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('UserPluginManagerController：precheckRemove 先于 busy/unsaved 生效，且不执行卸载', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-upc-precheck-'))
  let removeCalled = false
  try {
    const ctrl = new UserPluginManagerController({
      pluginsDir: root,
      isBusy: () => true,
      hasUnsavedChanges: () => true,
      precheckRemove: (id) =>
        id === 'active-only'
          ? {
              ok: false,
              status: 409,
              code: 'last-active-profile',
              message: '不能移除唯一激活 Bundle',
            }
          : undefined,
      removeFn: async () => {
        removeCalled = true
        return {
          ok: true,
          action: 'remove',
          pluginsDir: root,
          message: 'unexpected',
        }
      },
    })

    const blocked = await ctrl.removePlugin({ id: 'active-only', confirm: false })
    assert.equal(blocked.ok, false)
    if (!blocked.ok) {
      assert.equal(blocked.status, 409)
      assert.equal(blocked.code, 'last-active-profile')
      assert.match(blocked.message, /唯一激活 Bundle/)
    }
    assert.equal(removeCalled, false, '前置检查拦截后不得执行卸载')

    // 其它标识继续走原有 busy/unsaved 守卫，precheck 不改变既有语义。
    const busy = await ctrl.removePlugin({ id: 'other-plugin', confirm: true })
    assert.equal(busy.ok, false)
    if (!busy.ok) {
      assert.equal(busy.status, 409)
      assert.equal(busy.code, 'system-busy')
    }
    assert.equal(removeCalled, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('UserPluginManagerController：HTTP 仅允许合法 npm 包说明，严禁本地路径与参数注入', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-upc-spec-'))
  try {
    let installCalled = false
    let receivedAllowLocalPath: boolean | undefined
    const ctrl = new UserPluginManagerController({
      pluginsDir: root,
      isBusy: () => false,
      hasUnsavedChanges: () => false,
      installFn: async (_target, opts) => {
        installCalled = true
        receivedAllowLocalPath = opts.allowLocalPath
        return {
          ok: true,
          action: 'install',
          pluginsDir: opts.pluginsDir,
          message: 'ok',
        }
      },
    })

    for (const badTarget of [
      '',
      '   ',
      './local-plugin',
      '../escape',
      '/tmp/evil-plugin',
      '~/evil-plugin',
      'C:\\evil-plugin',
      '--registry=https://evil.test',
      'foo;rm -rf /',
      'foo@^1.0.0',
    ]) {
      const res = await ctrl.installNpmPlugin({ target: badTarget, confirm: true })
      assert.equal(res.ok, false, `expected ${badTarget} to be rejected`)
      if (!res.ok) {
        assert.equal(res.status, 400)
        assert.equal(res.code, 'invalid-package-spec')
      }
    }
    assert.equal(installCalled, false)

    // 非法 registry 也必须在预检被 400 拦截
    const badReg = await ctrl.installNpmPlugin({
      target: '@acme/beam@1.0.0',
      registry: 'file:///etc/passwd',
      confirm: true,
    })
    assert.equal(badReg.ok, false)
    if (!badReg.ok) {
      assert.equal(badReg.status, 400)
      assert.equal(badReg.code, 'invalid-registry')
    }

    // 合法 npm spec 调用 installFn 时必须强制传 allowLocalPath: false
    const ok = await ctrl.installNpmPlugin({ target: '@acme/beam@1.0.0', confirm: true })
    assert.equal(ok.ok, true)
    assert.equal(installCalled, true)
    assert.equal(receivedAllowLocalPath, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('UserPluginManagerController：checkUpdates 使用 mock fetch 并跳过 drop-in', async () => {
  const fetched: string[] = []
  const dropin: DiscoveredUserPlugin = {
    manifest: { id: 'local-dropin', entry: 'file:///plugins/local-dropin/index.js' },
    source: 'user-dropin',
    rootDir: '/plugins/local-dropin',
  }
  const npmPkg: DiscoveredUserPlugin = {
    manifest: { id: 'ext-beam', name: 'Ext Beam', entry: 'file:///plugins/node_modules/@acme/beam/index.js' },
    source: 'user-package',
    rootDir: '/plugins/node_modules/@acme/beam',
    packageName: '@acme/beam',
    version: '1.0.0',
  }

  const ctrl = new UserPluginManagerController({
    pluginsDir: '/plugins',
    isBusy: () => false,
    hasUnsavedChanges: () => false,
    scanFn: (pluginsDir) => ({
      pluginsDir,
      exists: true,
      plugins: [dropin, npmPkg],
      errors: [{ location: '/plugins/broken', reason: 'invalid manifest' }],
    }),
    fetchImpl: async (url) => {
      fetched.push(String(url))
      return new Response(JSON.stringify({ version: '1.3.0' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  })

  const badReg = await ctrl.checkUpdates({ registry: 'javascript:alert(1)' })
  assert.equal(badReg.ok, false)
  if (!badReg.ok) {
    assert.equal(badReg.status, 400)
    assert.equal(badReg.code, 'invalid-registry')
  }

  const res = await ctrl.checkUpdates({ registry: 'https://registry.example.test/' })
  assert.equal(res.ok, true)
  if (res.ok) {
    assert.deepEqual(fetched, ['https://registry.example.test/%40acme%2Fbeam/latest'])
    assert.equal(res.errors.length, 1)
    assert.equal(res.updates.length, 2)
    assert.equal(res.updates[0]?.hasUpdate, false)
    assert.equal(res.updates[0]?.source, 'user-dropin')
    assert.equal(res.updates[1]?.hasUpdate, true)
    assert.equal(res.updates[1]?.latestVersion, '1.3.0')
  }
})

test('UserPluginManagerController：install / rollback / update / remove 完整生命周期与钩子回落', async (t) => {
  // 假 npm 是带 shebang 的 `.mjs`：POSIX 靠内核 shebang 直接执行，Windows 的
  // CreateProcess 不认 shebang / PATHEXT 里的 .mjs，无法把它当可执行文件启动。
  if (process.platform === 'win32') {
    t.skip('假 npm 是带 shebang 的 .mjs 脚本；Windows 的 CreateProcess 不认 shebang，无法作为 npmBin 直接启动')
    return
  }
  const root = mkdtempSync(join(tmpdir(), 'bio-upc-lifecycle-'))
  const pluginsDir = join(root, 'plugins')
  const fakeNpm = writeFakeNpm(root)

  const appliedEvents: string[] = []
  let forceReconfigureFailure = false

  const ctrl = new UserPluginManagerController({
    pluginsDir,
    npmBin: fakeNpm,
    isBusy: () => false,
    hasUnsavedChanges: () => false,
    scanFn: scanUserPlugins,
    onApplied: async (event) => {
      appliedEvents.push(`${event.action}:${event.plugin?.manifest.id ?? event.removedId ?? ''}`)
      if (forceReconfigureFailure) {
        return { reload: false, restartRequired: true }
      }
      return { reload: true, restartRequired: false }
    },
  })

  try {
    // 1. 非 BiO 插件包应安装失败并回滚快照
    const nonPlugin = await ctrl.installNpmPlugin({ target: 'not-a-plugin@1.0.0', confirm: true })
    assert.equal(nonPlugin.ok, true)
    if (nonPlugin.ok) {
      assert.equal(nonPlugin.result.ok, false)
      assert.equal(nonPlugin.result.rolledBack, true)
      assert.equal(nonPlugin.result.reload, false)
      assert.equal(nonPlugin.result.restartRequired, false)
    }
    assert.equal(existsSync(join(pluginsDir, 'node_modules', 'not-a-plugin')), false)

    // 2. 合法 npm 插件安装并触发 onApplied + 进度回调
    const installStages: string[] = []
    const installed = await ctrl.installNpmPlugin(
      { target: '@acme/bio-plugin-beam@1.0.0', confirm: true },
      (stage) => installStages.push(stage),
    )
    assert.equal(installed.ok, true)
    if (installed.ok) {
      assert.equal(installed.result.ok, true, installed.result.message)
      assert.equal(installed.result.plugin?.manifest.id, 'ext-beam')
      assert.equal(installed.result.reload, true)
      assert.equal(installed.result.restartRequired, false)
    }
    assert.deepEqual(installStages, ['backup', 'install', 'verify', 'done'])
    assert.deepEqual(appliedEvents, ['install:ext-beam'])

    // 3. 更新 npm 插件后由于 ESM 缓存必须提示 restartRequired: true
    const updateStages: string[] = []
    const updated = await ctrl.updatePlugins(
      { id: 'ext-beam', confirm: true },
      (stage) => updateStages.push(stage),
    )
    assert.equal(updated.ok, true)
    if (updated.ok) {
      assert.equal(updated.result.ok, true, updated.result.message)
      assert.equal(updated.result.restartRequired, true)
      assert.equal(updated.result.plugins?.[0]?.version, '1.2.0')
    }
    assert.deepEqual(updateStages, ['backup', 'update', 'verify', 'done'])

    // 4. 非法 id 与不存在插件移除
    for (const badId of ['', '   ', '../evil', 'a/b', '-rf']) {
      const badRm = await ctrl.removePlugin({ id: badId, confirm: true })
      assert.equal(badRm.ok, false)
      if (!badRm.ok) {
        assert.equal(badRm.status, 400)
        assert.equal(badRm.code, 'invalid-plugin-id')
      }
    }

    const notFound = await ctrl.removePlugin({ id: 'missing-plugin', confirm: true })
    assert.equal(notFound.ok, false)
    if (!notFound.ok) {
      assert.equal(notFound.status, 404)
      assert.equal(notFound.code, 'plugin-not-found')
    }

    // 5. 若 reconfigure 无法运行，onApplied 回落 restartRequired: true
    forceReconfigureFailure = true
    const removed = await ctrl.removePlugin({ id: 'ext-beam', confirm: true })
    assert.equal(removed.ok, true)
    if (removed.ok) {
      assert.equal(removed.removedId, 'ext-beam')
      assert.equal(removed.reload, false)
      assert.equal(removed.restartRequired, true)
    }
    const rootPkg = JSON.parse(readFileSync(join(pluginsDir, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    assert.deepEqual(rootPkg.dependencies, {})
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
