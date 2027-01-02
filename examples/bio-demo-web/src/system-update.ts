import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import {
  applyPackageUpdates,
  checkForUpdates,
  rollbackSnapshot,
} from '@building-in-one/bio-updater'
import type {
  ApplyUpdateResult,
  PackageUpdateSpec,
  UpdateStatus,
} from '@building-in-one/bio-updater'

/**
 * 系统自更新控制器（Phase 1）：
 * 封装版本检查、自动检查偏好持久化、SSE 进度安装与失败回滚，
 * 并通过注入的守卫检查求解态与未保存修改，避免在计算或未保存时破坏运行环境。
 */
export interface SystemUpdateControllerOptions {
  readonly packageName?: string
  readonly currentVersion: string
  readonly dataDir: string
  readonly targetDir: string
  readonly defaultAutoCheck: boolean
  readonly desktopManaged?: boolean
  readonly registry?: string
  readonly isBusy: () => boolean
  readonly hasUnsavedChanges: () => boolean
  readonly checkFn?: typeof checkForUpdates
  readonly applyFn?: typeof applyPackageUpdates
  readonly rollbackFn?: typeof rollbackSnapshot
}

export interface SystemUpdateView extends UpdateStatus {
  readonly autoCheckEnabled: boolean
  readonly applying: boolean
  readonly hasRollbackSnapshot: boolean
  readonly desktopManaged: boolean
}

export interface ApplyRequestOptions {
  readonly packages?: readonly PackageUpdateSpec[]
  readonly confirm?: boolean
  readonly onProgress?: (stage: string, detail: string) => void
}

export interface GuardFailure {
  readonly ok: false
  readonly status: number
  readonly code: string
  readonly message: string
}

export type SystemUpdateAttempt<T> = ({ readonly ok: true } & T) | GuardFailure

interface UpdatePrefsFile {
  readonly autoCheckEnabled?: boolean
}

const BACKUP_DIR_NAME = '.bio-update-backup'

export class SystemUpdateController {
  readonly #packageName: string
  readonly #currentVersion: string
  readonly #dataDir: string
  readonly #targetDir: string
  readonly #desktopManaged: boolean
  readonly #registry: string | undefined
  readonly #isBusy: () => boolean
  readonly #hasUnsavedChanges: () => boolean
  readonly #checkFn: typeof checkForUpdates
  readonly #applyFn: typeof applyPackageUpdates
  readonly #rollbackFn: typeof rollbackSnapshot
  #autoCheckEnabled: boolean
  #cachedStatus: UpdateStatus | undefined
  #applying = false

  constructor(options: SystemUpdateControllerOptions) {
    this.#packageName = options.packageName ?? '@building-in-one/bio'
    this.#currentVersion = options.currentVersion
    this.#dataDir = options.dataDir
    this.#targetDir = options.targetDir
    this.#desktopManaged = options.desktopManaged === true
    this.#registry = options.registry
    this.#isBusy = options.isBusy
    this.#hasUnsavedChanges = options.hasUnsavedChanges
    this.#checkFn = options.checkFn ?? checkForUpdates
    this.#applyFn = options.applyFn ?? applyPackageUpdates
    this.#rollbackFn = options.rollbackFn ?? rollbackSnapshot
    this.#autoCheckEnabled = this.#readAutoCheckPref(options.defaultAutoCheck)
  }

  #prefsPath(): string {
    return join(this.#dataDir, 'update-prefs.json')
  }

  #readAutoCheckPref(fallback: boolean): boolean {
    try {
      const p = this.#prefsPath()
      if (!existsSync(p)) return fallback
      const parsed = JSON.parse(readFileSync(p, 'utf8')) as UpdatePrefsFile
      return typeof parsed.autoCheckEnabled === 'boolean' ? parsed.autoCheckEnabled : fallback
    } catch {
      return fallback
    }
  }

  #writeAutoCheckPref(enabled: boolean): void {
    const p = this.#prefsPath()
    let existing: Record<string, unknown> = {}
    try {
      if (existsSync(p)) {
        const parsed = JSON.parse(readFileSync(p, 'utf8')) as unknown
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          existing = parsed as Record<string, unknown>
        }
      }
    } catch {
      // 旧文件损坏时直接重建
    }
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(
      p,
      JSON.stringify({ ...existing, autoCheckEnabled: enabled }, null, 2) + '\n',
      'utf8',
    )
  }

  hasRollbackSnapshot(): boolean {
    return existsSync(join(this.#targetDir, BACKUP_DIR_NAME, 'package.json'))
  }

  #toView(status: UpdateStatus): SystemUpdateView {
    return {
      ...status,
      autoCheckEnabled: this.#autoCheckEnabled,
      applying: this.#applying,
      hasRollbackSnapshot: this.hasRollbackSnapshot(),
      desktopManaged: this.#desktopManaged,
    }
  }

  #desktopManagedStatus(): UpdateStatus {
    return {
      enabled: this.#autoCheckEnabled,
      packageName: this.#packageName,
      currentVersion: this.#currentVersion,
      latestVersion: null,
      hasUpdate: false,
      isBreaking: false,
      checkedAt: null,
      fromCache: true,
      registry: this.#registry ?? 'https://registry.npmjs.org',
      error: undefined,
    }
  }

  async getStatus(force = false): Promise<SystemUpdateView> {
    if (this.#desktopManaged) {
      // 桌面端由主进程 desktopUpdater 接管版本检查，服务端不再访问 npm registry（ADR-0083 P1-1 / P2-4）。
      this.#autoCheckEnabled = this.#readAutoCheckPref(this.#autoCheckEnabled)
      return this.#toView(this.#desktopManagedStatus())
    }
    if (!force && this.#cachedStatus !== undefined) {
      return this.#toView(this.#cachedStatus)
    }
    const status = await this.#checkFn({
      packageName: this.#packageName,
      currentVersion: this.#currentVersion,
      enabled: force ? true : this.#autoCheckEnabled,
      cachePath: join(this.#dataDir, 'update-cache.json'),
      ...(this.#registry ? { registry: this.#registry } : {}),
      force,
    })
    this.#cachedStatus = status
    return this.#toView(status)
  }

  async setAutoCheck(enabled: boolean): Promise<SystemUpdateView> {
    this.#autoCheckEnabled = enabled
    this.#writeAutoCheckPref(enabled)
    if (this.#desktopManaged) {
      return this.#toView(this.#desktopManagedStatus())
    }
    // 切换后立即刷新内存状态，使 enabled 字段反映最新偏好。
    const status = await this.#checkFn({
      packageName: this.#packageName,
      currentVersion: this.#currentVersion,
      enabled,
      cachePath: join(this.#dataDir, 'update-cache.json'),
      ...(this.#registry ? { registry: this.#registry } : {}),
      force: false,
    })
    this.#cachedStatus = status
    return this.#toView(status)
  }

  validateApply(options: ApplyRequestOptions): SystemUpdateAttempt<{ readonly packages: readonly PackageUpdateSpec[] }> {
    if (this.#desktopManaged) {
      return {
        ok: false,
        status: 400,
        code: 'desktop-managed-update',
        message: '桌面应用本体由桌面安装包 / 应用内更新管理，不支持通过 npm 覆盖核心文件；Bundle 与插件仍可按需安装。',
      }
    }
    if (this.#applying) {
      return {
        ok: false,
        status: 409,
        code: 'update-in-progress',
        message: '已有更新任务正在安装，请等待当前任务完成。',
      }
    }
    if (this.#isBusy()) {
      return {
        ok: false,
        status: 409,
        code: 'system-busy',
        message: '当前有求解或后台任务正在运行，请等待完成后再更新。',
      }
    }
    if (this.#hasUnsavedChanges() && options.confirm !== true) {
      return {
        ok: false,
        status: 409,
        code: 'unsaved-changes',
        message: '当前项目存在未保存的修改；请先保存或确认放弃未保存修改后再更新。',
      }
    }

    let packages = options.packages
    if (packages === undefined || packages.length === 0) {
      const latest = this.#cachedStatus?.latestVersion
      if (latest === undefined || latest === null || latest === '') {
        return {
          ok: false,
          status: 400,
          code: 'no-target-version',
          message: '尚未检测到可安装的目标版本，请先执行一次检查更新。',
        }
      }
      packages = [{ name: this.#packageName, version: latest }]
    }

    return { ok: true, packages }
  }

  async apply(options: ApplyRequestOptions): Promise<SystemUpdateAttempt<{ readonly result: ApplyUpdateResult }>> {
    const validated = this.validateApply(options)
    if (!validated.ok) return validated

    this.#applying = true
    try {
      const result = await this.#applyFn({
        targetDir: this.#targetDir,
        packages: validated.packages,
        ...(this.#registry ? { registry: this.#registry } : {}),
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
      })
      return { ok: true, result }
    } finally {
      this.#applying = false
    }
  }

  rollback(): SystemUpdateAttempt<{ readonly rolledBack: boolean; readonly message: string }> {
    if (this.#desktopManaged) {
      return {
        ok: false,
        status: 400,
        code: 'desktop-managed-update',
        message: '桌面应用本体不支持通过 npm 回滚，请重新安装对应版本的桌面安装包。',
      }
    }
    if (this.#applying) {
      return {
        ok: false,
        status: 409,
        code: 'update-in-progress',
        message: '更新正在进行中，无法回滚。',
      }
    }
    if (this.#isBusy()) {
      return {
        ok: false,
        status: 409,
        code: 'system-busy',
        message: '当前有求解或后台任务正在运行，请等待完成后再回滚。',
      }
    }
    if (!this.hasRollbackSnapshot()) {
      return {
        ok: false,
        status: 404,
        code: 'no-rollback-snapshot',
        message: '未找到可用的更新备份快照，无法回滚。',
      }
    }
    const rolledBack = this.#rollbackFn(this.#targetDir)
    return {
      ok: true,
      rolledBack,
      message: rolledBack
        ? '已恢复上一版本的清单快照，重启后生效。'
        : '回滚快照恢复失败，请检查目标目录权限。',
    }
  }
}
