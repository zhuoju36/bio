import type { DiscoveredUserPlugin } from '@building-in-one/bio-host'
import { scanUserPlugins } from '@building-in-one/bio-host'
import {
  checkUserPluginUpdates,
  installUserPlugin,
  isSafePluginIdentifier,
  isValidNpmPackageSpec,
  removeUserPlugin,
  updateUserPlugins,
  validateRegistryUrl,
} from '@building-in-one/bio-updater'
import type {
  ScanUserPluginsFn,
  UserPluginRecord,
  UserPluginScanErrorRecord,
  UserPluginUpdateInfo,
} from '@building-in-one/bio-updater'

import type { GuardFailure } from './system-update.ts'

export interface UserPluginAppliedEvent<TPlugin extends UserPluginRecord = DiscoveredUserPlugin> {
  readonly action: 'install' | 'remove'
  readonly pluginsDir: string
  readonly plugin?: TPlugin
  readonly removedId?: string
}

export interface UserPluginAppliedOutcome {
  readonly reload: boolean
  readonly restartRequired: boolean
}

export interface UserPluginManagerControllerOptions<
  TPlugin extends UserPluginRecord = DiscoveredUserPlugin,
> {
  readonly pluginsDir: string
  readonly registry?: string
  readonly npmBin?: string
  readonly isBusy: () => boolean
  readonly hasUnsavedChanges: () => boolean
  readonly scanFn?: ScanUserPluginsFn<TPlugin>
  readonly checkUpdatesFn?: typeof checkUserPluginUpdates<TPlugin>
  readonly installFn?: typeof installUserPlugin<TPlugin>
  readonly updateFn?: typeof updateUserPlugins<TPlugin>
  readonly removeFn?: typeof removeUserPlugin<TPlugin>
  readonly fetchImpl?: typeof fetch
  /**
   * 卸载前的额外前置检查（例如「唯一激活 Bundle 不可移除」）。
   *
   * 在标识合法性校验之后、busy / unsaved / 串行锁检查之前调用：这是**配置
   * 不变量**，不会因为再确认一次或等任务结束而变得可移除；返回 GuardFailure
   * 时不执行 npm uninstall / 文件删除。
   */
  readonly precheckRemove?: (id: string) => GuardFailure | undefined
  readonly onApplied?: (
    event: UserPluginAppliedEvent<TPlugin>,
  ) => Promise<UserPluginAppliedOutcome | void> | UserPluginAppliedOutcome | void
}

export interface CheckUserPluginUpdatesRequest {
  readonly registry?: string
}

export type CheckUserPluginUpdatesAttempt =
  | {
      readonly ok: true
      readonly pluginsDir: string
      readonly updates: readonly UserPluginUpdateInfo[]
      readonly errors: readonly UserPluginScanErrorRecord[]
    }
  | GuardFailure

export interface InstallNpmPluginRequest {
  readonly target: string
  readonly registry?: string
  readonly confirm?: boolean
}

export interface InstallNpmPluginOutcome<
  TPlugin extends UserPluginRecord = DiscoveredUserPlugin,
> {
  readonly ok: boolean
  readonly plugin?: TPlugin
  readonly reload: boolean
  readonly restartRequired: boolean
  readonly rolledBack?: boolean
  readonly message: string
}

export interface UpdateUserPluginsRequest {
  readonly id?: string
  readonly registry?: string
  readonly confirm?: boolean
}

export interface UpdateUserPluginsOutcome<
  TPlugin extends UserPluginRecord = DiscoveredUserPlugin,
> {
  readonly ok: boolean
  readonly plugins?: readonly TPlugin[]
  readonly errors?: readonly UserPluginScanErrorRecord[]
  readonly restartRequired: boolean
  readonly rolledBack?: boolean
  readonly message: string
}

export interface RemoveUserPluginRequest {
  readonly id: string
  readonly confirm?: boolean
}

export interface RemoveUserPluginSuccess {
  readonly ok: true
  readonly removedId: string
  readonly reload: boolean
  readonly restartRequired: boolean
  readonly message: string
}

export type UserPluginAttempt<T> = ({ readonly ok: true } & T) | GuardFailure

/**
 * 外部用户插件管理控制器（Phase 3）：
 *
 * 封装插件更新检查、受控 npm 安装、批量/定向更新与安全移除，
 * 并通过串行锁 `#operating` 与 `isBusy` / `hasUnsavedChanges` 守卫防止并发破坏运行时；
 * HTTP 层严格禁止本地路径安装（`allowLocalPath: false`）。
 */
export class UserPluginManagerController<
  TPlugin extends UserPluginRecord = DiscoveredUserPlugin,
> {
  readonly #pluginsDir: string
  readonly #registry: string | undefined
  readonly #npmBin: string | undefined
  readonly #isBusy: () => boolean
  readonly #hasUnsavedChanges: () => boolean
  readonly #scanFn: ScanUserPluginsFn<TPlugin>
  readonly #checkUpdatesFn: typeof checkUserPluginUpdates<TPlugin>
  readonly #installFn: typeof installUserPlugin<TPlugin>
  readonly #updateFn: typeof updateUserPlugins<TPlugin>
  readonly #removeFn: typeof removeUserPlugin<TPlugin>
  readonly #fetchImpl: typeof fetch | undefined
  readonly #precheckRemove: UserPluginManagerControllerOptions<TPlugin>['precheckRemove']
  readonly #onApplied: UserPluginManagerControllerOptions<TPlugin>['onApplied']
  #operating = false

  constructor(options: UserPluginManagerControllerOptions<TPlugin>) {
    this.#pluginsDir = options.pluginsDir
    this.#registry = options.registry
    this.#npmBin = options.npmBin
    this.#isBusy = options.isBusy
    this.#hasUnsavedChanges = options.hasUnsavedChanges
    this.#scanFn = options.scanFn ?? (scanUserPlugins as unknown as ScanUserPluginsFn<TPlugin>)
    this.#checkUpdatesFn = options.checkUpdatesFn ?? checkUserPluginUpdates<TPlugin>
    this.#installFn = options.installFn ?? installUserPlugin<TPlugin>
    this.#updateFn = options.updateFn ?? updateUserPlugins<TPlugin>
    this.#removeFn = options.removeFn ?? removeUserPlugin<TPlugin>
    this.#fetchImpl = options.fetchImpl
    this.#precheckRemove = options.precheckRemove
    this.#onApplied = options.onApplied
  }

  get operating(): boolean {
    return this.#operating
  }

  #resolveRegistry(
    requested: string | undefined,
  ): { readonly ok: true; readonly registry: string | undefined } | GuardFailure {
    const raw = requested !== undefined ? requested : this.#registry
    if (raw === undefined) {
      return { ok: true, registry: undefined }
    }
    const validated = validateRegistryUrl(raw)
    if (validated === null) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-registry',
        message: `非法 registry 地址（仅允许 http/https）：${raw}`,
      }
    }
    return { ok: true, registry: validated }
  }

  #checkMutationGuards(confirm: boolean | undefined): GuardFailure | null {
    if (this.#operating) {
      return {
        ok: false,
        status: 409,
        code: 'plugin-op-in-progress',
        message: '已有插件管理操作正在进行，请等待当前操作完成。',
      }
    }
    if (this.#isBusy()) {
      return {
        ok: false,
        status: 409,
        code: 'system-busy',
        message: '当前有求解或后台任务正在运行，请等待完成后再操作插件。',
      }
    }
    if (this.#hasUnsavedChanges() && confirm !== true) {
      return {
        ok: false,
        status: 409,
        code: 'unsaved-changes',
        message: '当前项目存在未保存的修改；请先保存或确认放弃未保存修改后再操作插件。',
      }
    }
    return null
  }

  async checkUpdates(
    options: CheckUserPluginUpdatesRequest = {},
  ): Promise<CheckUserPluginUpdatesAttempt> {
    const reg = this.#resolveRegistry(options.registry)
    if (!reg.ok) return reg

    const result = await this.#checkUpdatesFn({
      pluginsDir: this.#pluginsDir,
      scanUserPlugins: this.#scanFn,
      ...(reg.registry !== undefined ? { registry: reg.registry } : {}),
      ...(this.#fetchImpl !== undefined ? { fetchImpl: this.#fetchImpl } : {}),
    })
    if (!result.ok) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-registry',
        message: result.message,
      }
    }
    return {
      ok: true,
      pluginsDir: result.pluginsDir,
      updates: result.updates,
      errors: result.errors,
    }
  }

  validateInstall(
    options: InstallNpmPluginRequest,
  ): UserPluginAttempt<{ readonly target: string; readonly registry: string | undefined }> {
    if (typeof options.target !== 'string' || !isValidNpmPackageSpec(options.target)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-package-spec',
        message: `非法 npm 插件说明：${String(options.target)}（Web 接口仅允许合法 npm 包名及可选安全版本/标签，如 @scope/plugin@1.0.0）`,
      }
    }
    const reg = this.#resolveRegistry(options.registry)
    if (!reg.ok) return reg

    const guard = this.#checkMutationGuards(options.confirm)
    if (guard !== null) return guard

    return { ok: true, target: options.target, registry: reg.registry }
  }

  async installNpmPlugin(
    options: InstallNpmPluginRequest,
    onProgress?: (stage: string, detail: string) => void,
  ): Promise<UserPluginAttempt<{ readonly result: InstallNpmPluginOutcome<TPlugin> }>> {
    const precheck = this.validateInstall(options)
    if (!precheck.ok) return precheck

    this.#operating = true
    try {
      const installRes = await this.#installFn(precheck.target, {
        pluginsDir: this.#pluginsDir,
        scanUserPlugins: this.#scanFn,
        allowLocalPath: false,
        ...(precheck.registry !== undefined ? { registry: precheck.registry } : {}),
        ...(this.#npmBin !== undefined ? { npmBin: this.#npmBin } : {}),
        ...(onProgress !== undefined ? { onProgress } : {}),
      })

      if (!installRes.ok) {
        return {
          ok: true,
          result: {
            ok: false,
            reload: false,
            restartRequired: false,
            ...(installRes.rolledBack !== undefined ? { rolledBack: installRes.rolledBack } : {}),
            message: installRes.message,
          },
        }
      }

      let reload = true
      let restartRequired = false
      if (this.#onApplied !== undefined) {
        try {
          const outcome = await this.#onApplied({
            action: 'install',
            pluginsDir: this.#pluginsDir,
            ...(installRes.plugin !== undefined ? { plugin: installRes.plugin } : {}),
          })
          if (outcome !== undefined) {
            reload = outcome.reload
            restartRequired = outcome.restartRequired
          }
        } catch {
          reload = false
          restartRequired = true
        }
      }

      return {
        ok: true,
        result: {
          ok: true,
          ...(installRes.plugin !== undefined ? { plugin: installRes.plugin } : {}),
          reload,
          restartRequired,
          message: installRes.message,
        },
      }
    } finally {
      this.#operating = false
    }
  }

  validateUpdate(
    options: UpdateUserPluginsRequest = {},
  ): UserPluginAttempt<{ readonly id: string | undefined; readonly registry: string | undefined }> {
    if (options.id !== undefined && !isSafePluginIdentifier(options.id)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-plugin-id',
        message: `非法插件标识：${options.id}`,
      }
    }
    const reg = this.#resolveRegistry(options.registry)
    if (!reg.ok) return reg

    const guard = this.#checkMutationGuards(options.confirm)
    if (guard !== null) return guard

    return { ok: true, id: options.id, registry: reg.registry }
  }

  async updatePlugins(
    options: UpdateUserPluginsRequest = {},
    onProgress?: (stage: string, detail: string) => void,
  ): Promise<UserPluginAttempt<{ readonly result: UpdateUserPluginsOutcome<TPlugin> }>> {
    const precheck = this.validateUpdate(options)
    if (!precheck.ok) return precheck

    this.#operating = true
    try {
      const updateRes = await this.#updateFn({
        pluginsDir: this.#pluginsDir,
        scanUserPlugins: this.#scanFn,
        ...(precheck.id !== undefined ? { target: precheck.id } : {}),
        ...(precheck.registry !== undefined ? { registry: precheck.registry } : {}),
        ...(this.#npmBin !== undefined ? { npmBin: this.#npmBin } : {}),
        ...(onProgress !== undefined ? { onProgress } : {}),
      })

      // npm 包更新后由于 Node ESM 模块缓存同一 URL 不会重新加载，需重启进程生效
      const restartRequired =
        updateRes.ok &&
        (updateRes.updatedPackages !== undefined
          ? updateRes.updatedPackages.length > 0
          : (updateRes.plugins?.some((p) => p.source === 'user-package') ?? true))

      return {
        ok: true,
        result: {
          ok: updateRes.ok,
          ...(updateRes.plugins !== undefined ? { plugins: updateRes.plugins } : {}),
          ...(updateRes.errors !== undefined ? { errors: updateRes.errors } : {}),
          restartRequired,
          ...(updateRes.rolledBack !== undefined ? { rolledBack: updateRes.rolledBack } : {}),
          message: updateRes.message,
        },
      }
    } finally {
      this.#operating = false
    }
  }

  async removePlugin(
    options: RemoveUserPluginRequest,
  ): Promise<RemoveUserPluginSuccess | GuardFailure> {
    if (typeof options.id !== 'string' || !isSafePluginIdentifier(options.id)) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-plugin-id',
        message: `非法插件标识：${String(options.id)}`,
      }
    }
    const removalPrecheck = this.#precheckRemove?.(options.id)
    if (removalPrecheck !== undefined) return removalPrecheck
    const guard = this.#checkMutationGuards(options.confirm)
    if (guard !== null) return guard

    this.#operating = true
    try {
      const removeRes = await this.#removeFn(options.id, {
        pluginsDir: this.#pluginsDir,
        scanUserPlugins: this.#scanFn,
        ...(this.#npmBin !== undefined ? { npmBin: this.#npmBin } : {}),
      })

      if (!removeRes.ok) {
        if (removeRes.code === 'not-found' || removeRes.message.startsWith('未找到')) {
          return {
            ok: false,
            status: 404,
            code: 'plugin-not-found',
            message: removeRes.message,
          }
        }
        if (removeRes.code === 'invalid-input') {
          return {
            ok: false,
            status: 400,
            code: 'invalid-plugin-id',
            message: removeRes.message,
          }
        }
        return {
          ok: false,
          status: 500,
          code: 'plugin-remove-failed',
          message: removeRes.message,
        }
      }

      let reload = true
      let restartRequired = false
      if (this.#onApplied !== undefined) {
        try {
          const outcome = await this.#onApplied({
            action: 'remove',
            pluginsDir: this.#pluginsDir,
            removedId: options.id,
            ...(removeRes.plugin !== undefined ? { plugin: removeRes.plugin } : {}),
          })
          if (outcome !== undefined) {
            reload = outcome.reload
            restartRequired = outcome.restartRequired
          }
        } catch {
          reload = false
          restartRequired = true
        }
      }

      return {
        ok: true,
        removedId: options.id,
        reload,
        restartRequired,
        message: removeRes.message,
      }
    } finally {
      this.#operating = false
    }
  }
}
