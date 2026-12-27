import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { verifyDesktopUpdateManifest } from '../scripts/smoke-desktop-package.mjs'

test('verifyDesktopUpdateManifest：校验 app-update.yml 的 generic/latest 与 latest*.yml 产物一致性（ADR-0083 P0-1 / P3-1）', () => {
  const root = mkdtempSync(join(tmpdir(), 'bio-updater-manifest-'))
  const resourcesDir = join(root, 'resources')
  const releaseDir = join(root, 'release')
  try {
    mkdirSync(resourcesDir, { recursive: true })
    mkdirSync(releaseDir, { recursive: true })

    // 1. 合法 Windows 产物通过
    writeFileSync(
      join(resourcesDir, 'app-update.yml'),
      [
        'provider: generic',
        'channel: latest',
        'url: https://github.com/zhuoju36/bio/releases/download/nightly-desktop/',
      ].join('\n') + '\n',
      'utf8',
    )
    const exeName = 'BiO-0.1.11-nightly.20261227.42-win-x64.exe'
    writeFileSync(join(releaseDir, exeName), 'stub-exe', 'utf8')
    writeFileSync(join(releaseDir, `${exeName}.blockmap`), 'stub-blockmap', 'utf8')
    writeFileSync(
      join(releaseDir, 'latest.yml'),
      [
        'version: 0.1.11-nightly.20261227.42',
        'files:',
        `  - url: ${exeName}`,
        '    sha512: abc123==',
        `path: ${exeName}`,
        'sha512: abc123==',
      ].join('\n') + '\n',
      'utf8',
    )
    verifyDesktopUpdateManifest({ resourcesDir, releaseDir, platform: 'win32' })

    // 2. channel 漂移为 nightly 时必须拦截
    writeFileSync(
      join(resourcesDir, 'app-update.yml'),
      [
        'provider: generic',
        'channel: nightly',
        'url: https://github.com/zhuoju36/bio/releases/download/nightly-desktop/',
      ].join('\n') + '\n',
      'utf8',
    )
    assert.throws(
      () => verifyDesktopUpdateManifest({ resourcesDir, releaseDir, platform: 'win32' }),
      /channel 必须为 latest/u,
    )

    // 3. latest-mac.yml 缺失时必须拦截
    writeFileSync(
      join(resourcesDir, 'app-update.yml'),
      [
        'provider: generic',
        'channel: latest',
        'url: https://github.com/zhuoju36/bio/releases/download/nightly-desktop/',
      ].join('\n') + '\n',
      'utf8',
    )
    assert.throws(
      () => verifyDesktopUpdateManifest({ resourcesDir, releaseDir, platform: 'darwin' }),
      /缺少更新清单.*latest-mac\.yml/u,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
