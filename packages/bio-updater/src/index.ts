export {
  compareSemver,
  isAllowedPackageName,
  isBreakingUpgrade,
  parseSemver,
} from './semver.ts'
export type { ParsedSemver } from './semver.ts'
export {
  DEFAULT_CACHE_TTL_MS,
  DEFAULT_NPM_REGISTRY,
  RESTART_EXIT_CODE,
  applyPackageUpdates,
  checkForUpdates,
  rollbackSnapshot,
} from './updater.ts'
export type {
  ApplyUpdateOptions,
  ApplyUpdateResult,
  CheckUpdateOptions,
  PackageUpdateSpec,
  UpdateStatus,
} from './updater.ts'
