export {
  compareSemver,
  isAllowedPackageName,
  isBreakingUpgrade,
  isValidNpmPackageName,
  isValidNpmPackageSpec,
  parseSemver,
} from './semver.ts'
export type { ParsedSemver } from './semver.ts'
export {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_NPM_REGISTRY,
  RESTART_EXIT_CODE,
  applyPackageUpdates,
  checkForUpdates,
  resolveBundledNpmCliScript,
  resolveNpmCliScript,
  resolveNpmInvocation,
  rollbackSnapshot,
  runNpmCommand,
  saveSnapshot,
  validateRegistryUrl,
} from './updater.ts'
export type {
  ApplyUpdateOptions,
  ApplyUpdateResult,
  CheckUpdateOptions,
  NpmInvocation,
  PackageUpdateSpec,
  RunNpmCommandOptions,
  RunNpmCommandResult,
  UpdateStatus,
} from './updater.ts'
export {
  assertSafeDropinTree,
  checkUserPluginUpdates,
  installUserPlugin,
  isSafePluginIdentifier,
  removeUserPlugin,
  updateUserPlugins,
} from './user-plugins-manager.ts'
export type {
  CheckUserPluginUpdatesOptions,
  CheckUserPluginUpdatesResult,
  InstallUserPluginOptions,
  RemoveUserPluginOptions,
  ScanUserPluginsFn,
  UpdateUserPluginsOptions,
  UserPluginAction,
  UserPluginFailureCode,
  UserPluginManifestSummary,
  UserPluginOperationResult,
  UserPluginRecord,
  UserPluginScanErrorRecord,
  UserPluginScanOutcome,
  UserPluginSource,
  UserPluginUpdateInfo,
} from './user-plugins-manager.ts'
