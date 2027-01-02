import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  buildDesktopServerEnv,
  pickAvailableLoopbackPort,
  resolveDesktopDataDir,
  resolveDesktopServerEntry,
  resolveDesktopBundlesDir,
  seedBundledDefaultBundle,
  startDesktopServerController,
} from './runtime.ts'

test('resolveDesktopDataDir 与 resolveDesktopBundlesDir 遵循平台约定与环境变量覆盖', () => {
  assert.equal(
    resolveDesktopDataDir('win32', { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming' }, 'C:\\Users\\Alice'),
    join('C:\\Users\\Alice\\AppData\\Roaming', 'BiO', 'data'),
  )
  assert.equal(
    resolveDesktopBundlesDir('linux', {}, '/home/alice'),
    join('/home/alice', '.bio', 'bundles'),
  )
  assert.equal(
    resolveDesktopBundlesDir('linux', { BIO_BUNDLES_DIR: '/opt/bio/bundles' }, '/home/alice'),
    resolve('/opt/bio/bundles'),
  )
})

function resolve(p: string): string {
  return p
}

test('buildDesktopServerEnv 在 Electron 运行时注入 ELECTRON_RUN_AS_NODE=1 与 BIO_DESKTOP=1', () => {
  const env = buildDesktopServerEnv({
    baseEnv: { PATH: '/usr/bin' },
    port: 5199,
    dataDir: '/tmp/bio-data',
    bundlesDir: '/tmp/bio-bundles',
    desktopVersion: '0.1.1',
    isElectronRuntime: true,
  })
  assert.equal(env['ELECTRON_RUN_AS_NODE'], '1')
  assert.equal(env['BIO_DESKTOP'], '1')
  assert.equal(env['PORT'], '5199')
  assert.equal(env['BIO_DATA_DIR'], '/tmp/bio-data')
  assert.equal(env['BIO_BUNDLES_DIR'], '/tmp/bio-bundles')
  // M3：原生文件对话框返回的路径要能被服务端读取；缺省放开用户主目录。
  assert.equal(env['BIO_LOCAL_FILE_ROOTS'], homedir())
  const overridden = buildDesktopServerEnv({
    baseEnv: { BIO_LOCAL_FILE_ROOTS: '/srv/files' },
    port: 5199,
    dataDir: '/tmp/bio-data',
    bundlesDir: '/tmp/bio-bundles',
    desktopVersion: '0.1.1',
    isElectronRuntime: true,
  })
  assert.equal(overridden['BIO_LOCAL_FILE_ROOTS'], '/srv/files')
})

test('resolveDesktopServerEntry 优先读取 resources/server/dist/server.js', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-desktop-entry-'))
  try {
    const resEntry = join(root, 'resources', 'server', 'dist', 'server.js')
    mkdirSync(join(root, 'resources', 'server', 'dist'), { recursive: true })
    writeFileSync(resEntry, '// stub\n', 'utf8')

    const found = resolveDesktopServerEntry({
      env: {},
      resourcesPath: join(root, 'resources'),
      moduleDir: join(root, 'dist'),
    })
    assert.equal(found, resEntry)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('seedBundledDefaultBundle 仅在缺省且用户 Bundle 目录为空时复制内置 modeling Bundle', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-desktop-seed-'))
  try {
    const resourcesPath = join(root, 'resources')
    const bundledModeling = join(resourcesPath, 'bundled-bundles', 'node_modules', '@building-in-one', 'bio-bundle-modeling')
    mkdirSync(bundledModeling, { recursive: true })
    writeFileSync(join(bundledModeling, 'bundle.json'), '{"id":"modeling"}\n', 'utf8')

    const serverRoot = join(root, 'server')
    const bundlesDir = join(root, 'user-bundles')
    mkdirSync(serverRoot, { recursive: true })

    // 首次空目录 -> 复制成功
    assert.equal(seedBundledDefaultBundle({ serverRoot, bundlesDir, resourcesPath }), true)
    assert.equal(
      existsSync(join(bundlesDir, 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'bundle.json')),
      true,
    )

    // 已有任意 Bundle 后 -> 不再重复覆盖
    writeFileSync(
      join(bundlesDir, 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'marker.txt'),
      'user-modified',
      'utf8',
    )
    assert.equal(seedBundledDefaultBundle({ serverRoot, bundlesDir, resourcesPath }), false)
    assert.equal(
      readFileSync(
        join(bundlesDir, 'node_modules', '@building-in-one', 'bio-bundle-modeling', 'marker.txt'),
        'utf8',
      ),
      'user-modified',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('seedBundledDefaultBundle：只有 Addon Bundle 或契约包时仍播种默认 Base Bundle', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-desktop-seed-addon-only-'))
  try {
    const resourcesPath = join(root, 'resources')
    const bundledModeling = join(
      resourcesPath,
      'bundled-bundles',
      'node_modules',
      '@building-in-one',
      'bio-bundle-modeling',
    )
    mkdirSync(bundledModeling, { recursive: true })
    writeFileSync(join(bundledModeling, 'bundle.json'), '{"id":"modeling"}\n', 'utf8')

    const serverRoot = join(root, 'server')
    const bundlesDir = join(root, 'user-bundles')
    const scopedDir = join(bundlesDir, 'node_modules', '@building-in-one')
    mkdirSync(join(scopedDir, 'bio-bundle'), { recursive: true })
    mkdirSync(join(scopedDir, 'bio-bundle-addon-struct-multistory'), { recursive: true })
    mkdirSync(serverRoot, { recursive: true })

    assert.equal(seedBundledDefaultBundle({ serverRoot, bundlesDir, resourcesPath }), true)
    assert.equal(
      existsSync(join(scopedDir, 'bio-bundle-modeling', 'bundle.json')),
      true,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('pickAvailableLoopbackPort 首选端口被占用时自动回退到空闲环回端口', async () => {
  const blocker = createServer()
  await new Promise<void>((resolveListen) => {
    blocker.listen(0, '127.0.0.1', () => resolveListen())
  })
  const occupiedPort = (blocker.address() as { port: number }).port
  try {
    const picked = await pickAvailableLoopbackPort(occupiedPort)
    assert.notEqual(picked, occupiedPort)
    assert.ok(picked > 0)
  } finally {
    await new Promise<void>((resolveClose) => blocker.close(() => resolveClose()))
  }
})

test('startDesktopServerController 支持 /api/health 就绪探测、exit 75 平滑重启与 stop() 清理', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-desktop-proc-'))
  const markerPath = join(root, 'boot-count.txt')
  const serverEntry = join(root, 'fake-server.mjs')
  try {
    writeFileSync(
      serverEntry,
      [
        "import { createServer } from 'node:http'",
        "import { existsSync, readFileSync, writeFileSync } from 'node:fs'",
        `const marker = ${JSON.stringify(markerPath)}`,
        "const count = (existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : 0) + 1",
        "writeFileSync(marker, String(count), 'utf8')",
        'if (count === 1) { process.exit(75) }',
        'const srv = createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200); res.end('{\"ok\":true}'); return }",
        '  res.writeHead(404); res.end()',
        '})',
        "srv.listen(Number(process.env.PORT), '127.0.0.1')",
      ].join('\n'),
      'utf8',
    )

    const port = await pickAvailableLoopbackPort(0)
    const controller = startDesktopServerController({
      serverEntry,
      port,
      dataDir: root,
      bundlesDir: join(root, 'bundles'),
      desktopVersion: '0.1.1',
      isElectronRuntime: false,
      healthTimeoutMs: 5_000,
    })

    try {
      const ready = await controller.waitReady()
      assert.equal(ready, true)
      assert.equal(readFileSync(markerPath, 'utf8'), '2')
    } finally {
      await controller.stop()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('startDesktopServerController stop() 通过 IPC bio:shutdown 触发子进程优雅清理（ADR-0083 P0-2）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-desktop-ipc-stop-'))
  const shutdownMarker = join(root, 'graceful-shutdown.txt')
  const serverEntry = join(root, 'ipc-server.mjs')
  try {
    writeFileSync(
      serverEntry,
      [
        "import { createServer } from 'node:http'",
        "import { writeFileSync } from 'node:fs'",
        `const marker = ${JSON.stringify(shutdownMarker)}`,
        'const srv = createServer((req, res) => {',
        "  if (req.url === '/api/health') { res.writeHead(200); res.end('{\"ok\":true}'); return }",
        '  res.writeHead(404); res.end()',
        '})',
        "srv.listen(Number(process.env.PORT), '127.0.0.1')",
        "process.on('message', (msg) => {",
        "  if (msg && msg.type === 'bio:shutdown') {",
        "    writeFileSync(marker, 'ipc-graceful', 'utf8')",
        '    srv.closeAllConnections?.()',
        '    srv.close(() => process.exit(0))',
        '  }',
        '})',
      ].join('\n'),
      'utf8',
    )

    const port = await pickAvailableLoopbackPort(0)
    const controller = startDesktopServerController({
      serverEntry,
      port,
      dataDir: root,
      bundlesDir: join(root, 'bundles'),
      desktopVersion: '0.1.1',
      isElectronRuntime: false,
      healthTimeoutMs: 5_000,
    })

    try {
      assert.equal(await controller.waitReady(), true)
    } finally {
      await controller.stop()
    }
    assert.equal(readFileSync(shutdownMarker, 'utf8'), 'ipc-graceful')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
