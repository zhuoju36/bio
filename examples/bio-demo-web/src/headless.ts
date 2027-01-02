/**
 * Headless（无头）HTTP 服务端模式策略与边界判定（ADR-0078 M1）。
 *
 * 保持纯函数与零副作用，便于单测直接覆盖所有安全与权限边界：
 *  - 默认剥离内置 AI 助手（`bio-plugin-ai`、`bio-plugin-speech`）与纯前端壳插件
 *    （`bio-plugin-viewport`、`bio-plugin-command`），避免外部 Agent 调用 BiO 时出现
 *    嵌套/递归 AI 调用；
 *  - 默认允许在已安装 Bundle 间动态切换（`allowProfileSwitch: true`），但默认禁止通过 HTTP
 *    触发 `npm install/update/remove` 装卸 Bundle（`allowBundleManage: false`）；
 *  - 绑定非回环地址时强制要求配置 Bearer Token，并用常时间比对校验；
 *  - 保持既有交互模式（`enabled: false`）零行为变化。
 */

import { createHash, timingSafeEqual } from 'node:crypto'

import type { BioProfile } from '@building-in-one/bio-core'

import { isLoopbackHostname } from './local-request-guard.ts'

/** 变更工具确认策略。 */
export type HeadlessConfirmPolicy = 'require' | 'reversible-auto' | 'all-auto'

export const HEADLESS_CONFIRM_POLICIES: readonly HeadlessConfirmPolicy[] = [
  'require',
  'reversible-auto',
  'all-auto',
]

/** Headless 模式下默认剔除的内置 AI 助手与纯 UI 壳插件 ID。 */
export const HEADLESS_EXCLUDED_PLUGIN_IDS: ReadonlySet<string> = new Set([
  'bio-plugin-ai',
  'bio-plugin-speech',
  'bio-plugin-viewport',
  'bio-plugin-command',
])

/** 依赖浏览器 WebGL / BVH 视口的工具命名空间（headless 下显式拒绝）。 */
export const HEADLESS_VIEWPORT_ONLY_NAMESPACES: ReadonlySet<string> = new Set([
  'sunlight',
  'site',
  'metrics',
  'arch_mass',
  'bim',
])

/** 服务端启动时解析得到的无头策略（完整内部视图，含敏感 token）。 */
export interface HeadlessPolicy {
  readonly enabled: boolean
  readonly host: string
  readonly token: string | undefined
  readonly allowSolve: boolean
  readonly confirmPolicy: HeadlessConfirmPolicy
  readonly allowProfileSwitch: boolean
  readonly allowBundleManage: boolean
}

/** 暴露给 `/api/health` 的脱敏策略摘要（绝不返回 token 原文）。 */
export interface PublicHeadlessPolicy {
  readonly enabled: true
  readonly host: string
  readonly authRequired: boolean
  readonly allowSolve: boolean
  readonly confirmPolicy: HeadlessConfirmPolicy
  readonly allowProfileSwitch: boolean
  readonly allowBundleManage: boolean
}

export interface HeadlessBlockedRoute {
  readonly status: 404
  readonly code: 'headless-ai-disabled' | 'headless-ui-disabled'
  readonly message: string
}

export type HeadlessAuthResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly status: 401; readonly code: 'headless-unauthorized'; readonly message: string }

function parseBooleanFlag(
  raw: string | undefined,
  defaultValue: boolean,
  envName: string,
): boolean {
  if (raw === undefined || raw.trim() === '') return defaultValue
  const normalized = raw.trim().toLowerCase()
  if (normalized === '1' || normalized === 'true' || normalized === 'yes') return true
  if (normalized === '0' || normalized === 'false' || normalized === 'no') return false
  throw new Error(`环境变量 ${envName} 必须是 0/1 或 true/false，实际收到：${JSON.stringify(raw)}`)
}

function parseConfirmPolicy(raw: string | undefined): HeadlessConfirmPolicy {
  if (raw === undefined || raw.trim() === '') return 'require'
  const normalized = raw.trim().toLowerCase()
  if (
    normalized === 'require' ||
    normalized === 'reversible-auto' ||
    normalized === 'all-auto'
  ) {
    return normalized
  }
  throw new Error(
    `环境变量 BIO_HEADLESS_CONFIRM_POLICY 非法：${JSON.stringify(raw)}（允许值：${HEADLESS_CONFIRM_POLICIES.join(' | ')}）`,
  )
}

/** 监听地址是否为回环地址。 */
export function isLoopbackBindHost(host: string): boolean {
  return isLoopbackHostname(host)
}

/**
 * 从环境变量解析无头模式策略，并在非法配置（如非回环地址缺少 Token）时立刻抛错。
 */
export function resolveHeadlessPolicy(
  env: Readonly<Record<string, string | undefined>> = process.env,
): HeadlessPolicy {
  const enabled = parseBooleanFlag(env['BIO_HEADLESS'], false, 'BIO_HEADLESS')
  const host = env['BIO_HEADLESS_HOST']?.trim() || '127.0.0.1'
  const rawToken = env['BIO_HEADLESS_TOKEN']?.trim()
  const token = rawToken && rawToken.length > 0 ? rawToken : undefined
  const allowSolve = env['BIO_ALLOW_AGENT_SOLVE'] === '1'
  const confirmPolicy = enabled ? parseConfirmPolicy(env['BIO_HEADLESS_CONFIRM_POLICY']) : 'require'
  const allowProfileSwitch = parseBooleanFlag(
    env['BIO_HEADLESS_ALLOW_PROFILE_SWITCH'],
    true,
    'BIO_HEADLESS_ALLOW_PROFILE_SWITCH',
  )
  const allowBundleManage = parseBooleanFlag(
    env['BIO_HEADLESS_ALLOW_BUNDLE_MANAGE'],
    false,
    'BIO_HEADLESS_ALLOW_BUNDLE_MANAGE',
  )

  const policy: HeadlessPolicy = {
    enabled,
    host,
    token,
    allowSolve,
    confirmPolicy,
    allowProfileSwitch,
    allowBundleManage,
  }
  validateHeadlessPolicy(policy)
  return policy
}

/** 校验无头模式网络与鉴权约束；违规时抛出可操作错误并阻断启动。 */
export function validateHeadlessPolicy(policy: HeadlessPolicy): void {
  if (!policy.enabled) return
  if (!isLoopbackBindHost(policy.host) && policy.token === undefined) {
    throw new Error(
      `Headless 模式绑定非回环地址（${policy.host}）时必须配置鉴权 Token：` +
        '请通过 `--token <secret>` 或环境变量 `BIO_HEADLESS_TOKEN` 指定强随机密钥。',
    )
  }
}

/** 生成可安全暴露在 `/api/health` 的脱敏策略摘要。 */
export function publicHeadlessPolicySummary(policy: HeadlessPolicy): PublicHeadlessPolicy {
  return {
    enabled: true,
    host: policy.host,
    authRequired: policy.token !== undefined,
    allowSolve: policy.allowSolve,
    confirmPolicy: policy.confirmPolicy,
    allowProfileSwitch: policy.allowProfileSwitch,
    allowBundleManage: policy.allowBundleManage,
  }
}

function sha256Digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

/**
 * 校验 `Authorization: Bearer <token>`（常时间比对，避免长度与字节时序侧信道）。
 *
 * 未配置 token 时放行；配置了 token 时，`GET /api/health` 保持可探活（只返回脱敏摘要），
 * 其余 `/api/*` 请求必须携带精确匹配的 Bearer token。
 */
export function checkHeadlessBearerAuth(
  input: {
    readonly method: string | undefined
    readonly pathname: string
    readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
  },
  policy: HeadlessPolicy,
): HeadlessAuthResult {
  if (!policy.enabled || policy.token === undefined) return { ok: true }
  const method = (input.method ?? 'GET').toUpperCase()
  if (method === 'GET' && input.pathname === '/api/health') return { ok: true }
  if (!input.pathname.startsWith('/api/')) return { ok: true }

  const rawHeader = input.headers['authorization'] ?? input.headers['Authorization']
  const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (typeof header !== 'string' || !/^Bearer\s+/i.test(header)) {
    return {
      ok: false,
      status: 401,
      code: 'headless-unauthorized',
      message: 'Headless 服务已启用鉴权：请在请求头提供 Authorization: Bearer <token>。',
    }
  }
  const provided = header.replace(/^Bearer\s+/i, '').trim()
  const ok =
    provided.length > 0 &&
    timingSafeEqual(sha256Digest(provided), sha256Digest(policy.token))
  if (!ok) {
    return {
      ok: false,
      status: 401,
      code: 'headless-unauthorized',
      message: 'Bearer Token 无效或与服务端配置不匹配。',
    }
  }
  return { ok: true }
}

/**
 * 在 headless 模式下拦截内置 AI 助手路由与前端静态资源路由。
 * 返回 `null` 表示属于正常无头 API 路由，放行继续处理。
 */
export function classifyHeadlessBlockedRoute(pathname: string): HeadlessBlockedRoute | null {
  if (pathname === '/api/ai' || pathname.startsWith('/api/ai/')) {
    return {
      status: 404,
      code: 'headless-ai-disabled',
      message:
        'Headless 模式默认不启用内置 AI 助手（/api/ai/*），以避免外部 Agent 递归调用内置 AI；' +
        '请直接通过 /api/tools 与领域 API 驱动 BiO。',
    }
  }
  if (!pathname.startsWith('/api/')) {
    return {
      status: 404,
      code: 'headless-ui-disabled',
      message:
        '当前 BiO 运行在无头（Headless）服务端模式，不托管前端页面或客户端静态资源；' +
        '请访问 /api/health、/api/profile、/api/tools 等 HTTP API。',
    }
  }
  return null
}

/**
 * 从 Profile 装配层中剥离内置 AI 助手与纯 UI 壳插件（不修改原对象）。
 * 同时清理剩余插件 `requires` / `recommends` 中对被剥离插件的引用，避免领域插件因缺 UI 依赖而启动失败。
 */
export function stripHeadlessExcludedPlugins(profile: BioProfile): BioProfile {
  return {
    ...profile,
    layers: profile.layers.map((layer) => ({
      ...layer,
      manifests: layer.manifests
        .filter((manifest) => !HEADLESS_EXCLUDED_PLUGIN_IDS.has(manifest.id))
        .map((manifest) => {
          const { client: _omittedClient, ...rest } = manifest
          const nextRequires = rest.requires?.filter(
            (dep) => !HEADLESS_EXCLUDED_PLUGIN_IDS.has(dep),
          )
          const nextRecommends = rest.recommends?.filter(
            (dep) => !HEADLESS_EXCLUDED_PLUGIN_IDS.has(dep),
          )
          return {
            ...rest,
            ...(nextRequires !== undefined ? { requires: nextRequires } : {}),
            ...(nextRecommends !== undefined ? { recommends: nextRecommends } : {}),
          }
        }),
    })),
  }
}
