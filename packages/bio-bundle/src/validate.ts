/**
 * bundle 清单校验：**不抛异常**，把问题一条条报出来。
 *
 * 为什么用 `unknown` 入参而不是 `BioBundleManifest`：安装器/registry 读到的
 * 是 JSON 或第三方 JS 对象，`as BioBundleManifest` 只是类型断言、运行时随时
 * 可能是垃圾。校验器必须能对垃圾输入给出可读诊断，而不是在 `.layers.map`
 * 上炸掉。类型化调用方不受影响（`BioBundleManifest` 会被接受）。
 *
 * 校验范围是**契约必需的字段**：id/version/kind/extends/layers 唯一性/
 * publisher/overrides 权限/capabilities 非空。插件 manifest 的完整语义仍归
 * bio-core 的 `PluginManifest`，这里只要求 id/entry 可装配。
 */

import { isNonEmptyString, isRecord } from '@building-in-one/bio-core'
import type { BioBundleIssue } from './types.ts'
import { isValidSemverRange, parseSemver } from './semver.ts'

/** bundle id 的格式：小写字母/数字开头，允许 `.` `_` `-`。 */
const BUNDLE_ID = /^[a-z0-9][a-z0-9._-]*$/

/** 允许出现在 overrides 里的权限名。 */
export const PERMISSION_PROFILE_OVERRIDE = 'profile.override'

/** 校验一个 bundle 清单；返回问题列表，空数组表示合法。 */
export function validateBioBundle(manifest: unknown): BioBundleIssue[] {
  const issues: BioBundleIssue[] = []

  if (!isRecord(manifest)) {
    issues.push({ path: '', message: 'bundle 清单必须是一个对象。' })
    return issues
  }

  if (manifest['schemaVersion'] !== 1) {
    issues.push({ path: 'schemaVersion', message: 'schemaVersion 必须是 1。' })
  }

  const kind = manifest['kind']
  if (kind !== 'base' && kind !== 'addon') {
    issues.push({ path: 'kind', message: 'kind 必须是 "base" 或 "addon"。' })
  }

  const id = manifest['id']
  if (!isNonEmptyString(id) || !BUNDLE_ID.test(id)) {
    issues.push({
      path: 'id',
      message: 'bundle id 必须是非空、小写字母/数字开头，且只含小写字母、数字、"."、"_"、"-"。',
    })
  }

  if (!isNonEmptyString(manifest['name'])) {
    issues.push({ path: 'name', message: 'name 不能为空。' })
  }

  if (manifest['description'] !== undefined && typeof manifest['description'] !== 'string') {
    issues.push({ path: 'description', message: 'description 必须是字符串。' })
  }

  const version = manifest['version']
  if (!isNonEmptyString(version) || parseSemver(version) === null) {
    issues.push({ path: 'version', message: 'version 必须是合法 semver，如 "0.1.0"。' })
  }

  validatePublisher(manifest['publisher'], issues)
  validateExtends(manifest['extends'], issues)
  validateLayers(manifest['layers'], issues)
  validateStringList(manifest['capabilities'], 'capabilities', issues)
  const permissions = validateStringList(manifest['permissions'], 'permissions', issues)
  validateOverrides(manifest['overrides'], permissions, issues)
  validateConflicts(manifest['conflicts'], id, issues)
  validateEngines(manifest['engines'], issues)
  validateOrder(manifest['order'], issues)

  return issues
}

function validatePublisher(publisher: unknown, issues: BioBundleIssue[]): void {
  if (!isRecord(publisher)) {
    issues.push({ path: 'publisher', message: 'publisher 必须是对象，至少含 id。' })
    return
  }
  const publisherId = publisher['id']
  if (!isNonEmptyString(publisherId) || !BUNDLE_ID.test(publisherId)) {
    issues.push({
      path: 'publisher.id',
      message: 'publisher.id 必须是非空、小写字母/数字开头，且只含小写字母、数字、"."、"_"、"-"。',
    })
  }
  if (publisher['name'] !== undefined && !isNonEmptyString(publisher['name'])) {
    issues.push({ path: 'publisher.name', message: 'publisher.name 必须是非空字符串。' })
  }
  for (const key of ['official', 'verified'] as const) {
    if (publisher[key] !== undefined && typeof publisher[key] !== 'boolean') {
      issues.push({ path: `publisher.${key}`, message: `publisher.${key} 必须是布尔值。` })
    }
  }
}

function validateExtends(value: unknown, issues: BioBundleIssue[]): void {
  if (value === undefined) return
  if (typeof value === 'string') {
    if (!isNonEmptyString(value) || !BUNDLE_ID.test(value)) {
      issues.push({ path: 'extends', message: 'extends 的 bundle id 不合法。' })
    }
    return
  }
  if (!isRecord(value)) {
    issues.push({
      path: 'extends',
      message: 'extends 必须是 bundle id 字符串，或 { bundle, range? } 对象。',
    })
    return
  }
  const bundle = value['bundle']
  if (!isNonEmptyString(bundle) || !BUNDLE_ID.test(bundle)) {
    issues.push({ path: 'extends.bundle', message: 'extends.bundle 必须是非空 bundle id。' })
  }
  const range = value['range']
  if (range !== undefined) {
    if (!isNonEmptyString(range) || !isValidSemverRange(range)) {
      issues.push({
        path: 'extends.range',
        message: 'extends.range 不是合法 semver 范围（支持 ^ ~ >= <= > < = 与 ||）。',
      })
    }
  }
}

function validateLayers(value: unknown, issues: BioBundleIssue[]): void {
  if (!Array.isArray(value)) {
    issues.push({ path: 'layers', message: 'layers 必须是数组（可以是空数组）。' })
    return
  }

  const layerIds = new Map<string, number>()
  const manifestIds = new Map<string, string>()

  value.forEach((layer, layerIndex) => {
    const layerPath = `layers[${layerIndex}]`
    if (!isRecord(layer)) {
      issues.push({ path: layerPath, message: 'layer 必须是 { layerId, manifests } 对象。' })
      return
    }
    const layerId = layer['layerId']
    if (!isNonEmptyString(layerId)) {
      issues.push({ path: `${layerPath}.layerId`, message: 'layer 的 layerId 不能为空。' })
    } else {
      const previous = layerIds.get(layerId)
      if (previous !== undefined) {
        issues.push({
          path: `${layerPath}.layerId`,
          message: `layer id "${layerId}" 在同一个 bundle 内重复（首次出现在 layers[${previous}]）。`,
        })
      } else {
        layerIds.set(layerId, layerIndex)
      }
    }

    const manifests = layer['manifests']
    if (!Array.isArray(manifests)) {
      issues.push({ path: `${layerPath}.manifests`, message: 'layer.manifests 必须是数组。' })
      return
    }
    manifests.forEach((entry, manifestIndex) => {
      const manifestPath = `${layerPath}.manifests[${manifestIndex}]`
      if (!isRecord(entry)) {
        issues.push({ path: manifestPath, message: '插件 manifest 必须是对象。' })
        return
      }
      const manifestId = entry['id']
      if (!isNonEmptyString(manifestId)) {
        issues.push({ path: `${manifestPath}.id`, message: '插件 manifest 的 id 不能为空。' })
      } else {
        const previous = manifestIds.get(manifestId)
        if (previous !== undefined) {
          issues.push({
            path: `${manifestPath}.id`,
            message: `插件 manifest id "${manifestId}" 在同一个 bundle 内重复（首次出现在 ${previous}）。`,
          })
        } else {
          manifestIds.set(manifestId, manifestPath)
        }
      }
      if (!isNonEmptyString(entry['entry'])) {
        issues.push({ path: `${manifestPath}.entry`, message: '插件 manifest 的 entry 不能为空。' })
      }
    })
  })
}

function validateStringList(
  value: unknown,
  path: string,
  issues: BioBundleIssue[],
): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    issues.push({ path, message: `${path} 必须是字符串数组。` })
    return []
  }
  const result: string[] = []
  value.forEach((item, index) => {
    if (!isNonEmptyString(item)) {
      issues.push({ path: `${path}[${index}]`, message: `${path}[${index}] 不能是空字符串。` })
      return
    }
    result.push(item)
  })
  return result
}

function validateOverrides(
  value: unknown,
  permissions: readonly string[],
  issues: BioBundleIssue[],
): void {
  if (value === undefined) return
  const overrides = validateStringList(value, 'overrides', issues)
  if (value !== undefined && !Array.isArray(value)) return
  if (overrides.length === 0) return
  if (!permissions.includes(PERMISSION_PROFILE_OVERRIDE)) {
    issues.push({
      path: 'overrides',
      message: `声明 overrides 时 permissions 必须含 "${PERMISSION_PROFILE_OVERRIDE}"：覆盖是显式授予的权限，不按 publisher 自动放行。`,
      code: 'override.permission',
    })
  }
}

function validateConflicts(value: unknown, id: unknown, issues: BioBundleIssue[]): void {
  if (value === undefined) return
  const conflicts = validateStringList(value, 'conflicts', issues)
  if (isNonEmptyString(id) && conflicts.includes(id)) {
    issues.push({ path: 'conflicts', message: 'conflicts 不能包含自身 bundle id。' })
  }
}

function validateEngines(value: unknown, issues: BioBundleIssue[]): void {
  if (value === undefined) return
  if (!isRecord(value)) {
    issues.push({ path: 'engines', message: 'engines 必须是 { bio?: string } 对象。' })
    return
  }
  const bio = value['bio']
  if (bio === undefined) return
  if (!isNonEmptyString(bio) || !isValidSemverRange(bio)) {
    issues.push({ path: 'engines.bio', message: 'engines.bio 不是合法 semver 范围。' })
  }
}

function validateOrder(value: unknown, issues: BioBundleIssue[]): void {
  if (value === undefined) return
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    issues.push({ path: 'order', message: 'order 必须是有限数字（默认 0）。' })
  }
}
