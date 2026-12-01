/**
 * `@building-in-one/bio-bundle` —— bundle 组合契约（P230 第一步）。
 *
 * 对外只有三件事：
 *
 *  - 类型：`BioBundleManifest` / `BioBundleLock` / `BioBundleComposition` 等；
 *  - {@link validateBioBundle}：不抛异常的清单校验，给安装器/UI 报可读问题；
 *  - {@link composeBundles}：base + addons → `BioProfile` + lock + diagnostics。
 *
 * 组合规则与"官方/第三方同规则"的完整说明见 `docs/bundle.md`。
 */

export type {
  BioBundleComposeInput,
  BioBundleComposition,
  BioBundleDiagnostic,
  BioBundleExtends,
  BioBundleIssue,
  BioBundleKind,
  BioBundleLock,
  BioBundleLockBundle,
  BioBundleLockLayer,
  BioBundleManifest,
  BioBundlePublisher,
} from './types.ts'

export { composeBundles } from './compose.ts'
export { PERMISSION_PROFILE_OVERRIDE, validateBioBundle } from './validate.ts'

// 装配产物是 bio-core 的 BioProfile/ProfileLayer；组合器只做拼接，不引入新模型。
export type { BioProfile, PluginManifest, ProfileLayer } from '@building-in-one/bio-core'
