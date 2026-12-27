import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { UpdateStatus } from '@building-in-one/bio-updater'
import { SystemUpdateController } from './system-update.ts'

function makeStatus(overrides: Partial<UpdateStatus> = {}): UpdateStatus {
  return {
    enabled: true,
    packageName: '@building-in-one/bio',
    currentVersion: '0.1.0',
    latestVersion: '0.2.0',
    hasUpdate: true,
    isBreaking: false,
    checkedAt: '2026-12-02T00:00:00.000Z',
    fromCache: false,
    registry: 'https://registry.npmjs.org',
    error: undefined,
    ...overrides,
  }
}

test('SystemUpdateController：自动检查偏好持久化并生效', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-sys-upd-'))
  try {
    let lastEnabled: boolean | undefined
    const ctrl = new SystemUpdateController({
      currentVersion: '0.1.0',
      dataDir: dir,
      targetDir: dir,
      defaultAutoCheck: true,
      isBusy: () => false,
      hasUnsavedChanges: () => false,
      checkFn: async (opts) => {
        lastEnabled = opts.enabled
        return makeStatus({ enabled: opts.enabled ?? true, hasUpdate: opts.enabled !== false })
      },
    })

    const initial = await ctrl.getStatus(false)
    assert.equal(initial.autoCheckEnabled, true)
    assert.equal(lastEnabled, true)

    const disabled = await ctrl.setAutoCheck(false)
    assert.equal(disabled.autoCheckEnabled, false)
    assert.equal(lastEnabled, false)

    // 新建实例应从磁盘读回持久化偏好
    const ctrl2 = new SystemUpdateController({
      currentVersion: '0.1.0',
      dataDir: dir,
      targetDir: dir,
      defaultAutoCheck: true,
      isBusy: () => false,
      hasUnsavedChanges: () => false,
      checkFn: async (opts) => makeStatus({ enabled: opts.enabled ?? true }),
    })
    const reloaded = await ctrl2.getStatus(false)
    assert.equal(reloaded.autoCheckEnabled, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SystemUpdateController：求解忙态与未保存修改守卫拦截 apply', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-sys-upd-guard-'))
  try {
    let busy = true
    let unsaved = false
    const ctrl = new SystemUpdateController({
      currentVersion: '0.1.0',
      dataDir: dir,
      targetDir: dir,
      defaultAutoCheck: true,
      isBusy: () => busy,
      hasUnsavedChanges: () => unsaved,
      checkFn: async () => makeStatus(),
    })
    await ctrl.getStatus(true)

    const busyRes = ctrl.validateApply({ confirm: true })
    assert.equal(busyRes.ok, false)
    if (!busyRes.ok) {
      assert.equal(busyRes.status, 409)
      assert.equal(busyRes.code, 'system-busy')
    }

    busy = false
    unsaved = true
    const unsavedRes = ctrl.validateApply({ confirm: false })
    assert.equal(unsavedRes.ok, false)
    if (!unsavedRes.ok) {
      assert.equal(unsavedRes.status, 409)
      assert.equal(unsavedRes.code, 'unsaved-changes')
    }

    const confirmedRes = ctrl.validateApply({ confirm: true })
    assert.equal(confirmedRes.ok, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SystemUpdateController：apply 推送进度并在存在快照时支持 rollback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-sys-upd-apply-'))
  try {
    const stages: string[] = []
    let rolledBackDir = ''
    const ctrl = new SystemUpdateController({
      currentVersion: '0.1.0',
      dataDir: dir,
      targetDir: dir,
      defaultAutoCheck: true,
      isBusy: () => false,
      hasUnsavedChanges: () => false,
      checkFn: async () => makeStatus(),
      applyFn: async (opts) => {
        opts.onProgress?.('backup', 'backing up')
        mkdirSync(join(opts.targetDir, '.bio-update-backup'), { recursive: true })
        writeFileSync(join(opts.targetDir, '.bio-update-backup', 'package.json'), '{}', 'utf8')
        opts.onProgress?.('install', 'installing')
        opts.onProgress?.('done', 'done')
        return { ok: true, rolledBack: false, message: 'ok' }
      },
      rollbackFn: (targetDir) => {
        rolledBackDir = targetDir
        return true
      },
    })

    // 未备份时回滚返回 404
    const noSnap = ctrl.rollback()
    assert.equal(noSnap.ok, false)
    if (!noSnap.ok) assert.equal(noSnap.status, 404)

    await ctrl.getStatus(true)
    const applied = await ctrl.apply({
      confirm: true,
      onProgress: (stage) => stages.push(stage),
    })
    assert.equal(applied.ok, true)
    assert.deepEqual(stages, ['backup', 'install', 'done'])
    assert.equal(ctrl.hasRollbackSnapshot(), true)

    const rb = ctrl.rollback()
    assert.equal(rb.ok, true)
    assert.equal(rolledBackDir, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('SystemUpdateController desktopManaged=true 时标记桌面托管、不请求 npm 且保留偏好文件扩展键', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bio-sys-update-desktop-'))
  try {
    writeFileSync(
      join(dir, 'update-prefs.json'),
      JSON.stringify({ autoCheckEnabled: false, customKey: 'keep-me' }, null, 2) + '\n',
      'utf8',
    )
    let checkCalls = 0
    const ctrl = new SystemUpdateController({
      currentVersion: '0.1.1',
      dataDir: dir,
      targetDir: dir,
      defaultAutoCheck: false,
      desktopManaged: true,
      isBusy: () => false,
      hasUnsavedChanges: () => false,
      checkFn: async () => {
        checkCalls += 1
        return makeStatus({ currentVersion: '0.1.1' })
      },
    })
    const status = await ctrl.getStatus(true)
    assert.equal(status.desktopManaged, true)
    assert.equal(status.hasUpdate, false)
    assert.equal(checkCalls, 0, '桌面托管模式下服务端不应访问 npm registry（ADR-0083 P1-1）')

    await ctrl.setAutoCheck(true)
    assert.equal(checkCalls, 0)
    const savedPrefs = JSON.parse(
      (await import('node:fs')).readFileSync(join(dir, 'update-prefs.json'), 'utf8'),
    ) as { autoCheckEnabled?: boolean; customKey?: string }
    assert.equal(savedPrefs.autoCheckEnabled, true)
    assert.equal(savedPrefs.customKey, 'keep-me', '写入偏好应保留其余字段（ADR-0083 P2-4）')

    const applied = await ctrl.apply({ confirm: true })
    assert.equal(applied.ok, false)
    if (!applied.ok) {
      assert.equal(applied.status, 400)
      assert.equal(applied.code, 'desktop-managed-update')
    }

    const rb = ctrl.rollback()
    assert.equal(rb.ok, false)
    if (!rb.ok) {
      assert.equal(rb.status, 400)
      assert.equal(rb.code, 'desktop-managed-update')
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
