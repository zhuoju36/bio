import { IfcIfcProfileRegistryImpl } from '@building-in-one/bio-core'
import type { IfcProfile, IfcProfileRegistry, IfcProfileValidator } from '@building-in-one/bio-core'

import { createExternalIdsValidatorFromEnvironment } from './ids-validator.ts'
import type { IfcProfileRegistration } from './services.ts'

/**
 * 平台提供的 IFC 投影 profile。
 *
 * 路径遵循 `schemas/ids/README.md` 与 `docs/ids-profile-guide.md` 的约定；
 * 平台只提供 profile 声明与机制，`.ids` 内容由平台维护者在第 1 项中补齐。
 * 在对应 `.ids` 文件存在之前，注入外部校验器后校验会以"IDS 文件不存在"
 * 显式失败；未注入校验器时注册表本身 fail-closed。
 */

/** 结构专业交换视图。 */
export const STRUCT_IFC_PROFILE: IfcProfile = Object.freeze({
  id: 'struct',
  discipline: 'struct',
  ids: 'schemas/ids/struct.ids',
  ifcSchema: 'IFC4',
  version: '1.0.0',
})

/** 建筑专业交换视图。 */
export const ARCH_IFC_PROFILE: IfcProfile = Object.freeze({
  id: 'arch',
  discipline: 'arch',
  ids: 'schemas/ids/arch.ids',
  ifcSchema: 'IFC4',
  version: '1.0.0',
})

/** 平台内置的全部 IFC profile。 */
export const PLATFORM_IFC_PROFILES: readonly IfcProfile[] = Object.freeze([
  STRUCT_IFC_PROFILE,
  ARCH_IFC_PROFILE,
])

/** 把 profile 列表转换成注册项。 */
export function createIfcProfileRegistrations(
  profiles: readonly IfcProfile[],
  validator?: IfcProfileValidator,
): readonly IfcProfileRegistration[] {
  return profiles.map((profile) =>
    validator === undefined ? { profile } : { profile, validator },
  )
}

/** 平台 profile 注册选项。 */
export interface PlatformIfcProfileRegistrationOptions {
  /** 所有平台 profile 共用的外部校验器；缺省时保持 fail-closed。 */
  readonly validator?: IfcProfileValidator
}

/** 把平台内置 profile 转成 `BioOptions.ifcProfiles` 可用的注册项。 */
export function createPlatformIfcProfileRegistrations(
  options: PlatformIfcProfileRegistrationOptions = {},
): readonly IfcProfileRegistration[] {
  return createIfcProfileRegistrations(PLATFORM_IFC_PROFILES, options.validator)
}

/** 用一组注册项组装内存 profile 注册表（供 CLI 与测试复用）。 */
export function createIfcProfileRegistry(
  registrations: readonly IfcProfileRegistration[],
): IfcProfileRegistry {
  const registry = new IfcIfcProfileRegistryImpl()
  for (const registration of registrations) {
    registry.register(registration.profile, registration.validator)
  }
  return registry
}

export interface PlatformIfcProfileSetup {
  /** 可直接传给 `createHost({ ifcProfiles })` 的注册项。 */
  readonly registrations: readonly IfcProfileRegistration[]
  /** 部署方是否通过环境变量启用了外部 IDS 校验器。 */
  readonly validatorEnabled: boolean
  /** 环境变量配置无效时的可操作原因；此时不注册校验器，校验保持 fail-closed。 */
  readonly configError?: string
}

/**
 * 从部署环境读取外部 IDS 校验器配置并组装平台 profile。
 *
 * 未配置命令时只注册 profile、不注册校验器（fail-closed）。
 * 配置不完整或非法时同样不注册校验器，并把原因返回给调用方记录。
 */
export function createPlatformIfcProfileSetup(
  env: Readonly<Record<string, string | undefined>> = process.env,
): PlatformIfcProfileSetup {
  const resolved = createExternalIdsValidatorFromEnvironment(env)
  if (!resolved.ok) {
    return {
      registrations: createPlatformIfcProfileRegistrations(),
      validatorEnabled: false,
      configError: resolved.error,
    }
  }
  const validator = resolved.validator
  return {
    registrations: createPlatformIfcProfileRegistrations(
      validator === undefined ? {} : { validator },
    ),
    validatorEnabled: validator !== undefined,
  }
}
