/**
 * 内核能力协商的 HTTP 决策层（纯函数，不碰 request/response）。
 *
 * 两件事：
 *
 *  1. `/api/solid/status` 的成功体里加 `backend` / `capabilities` / `features`
 *     三块（worker 状态本身没有任何"换后端"信息）；错误映射仍由 server 的
 *     `writeSolidError` 走 `httpStatusOf`，本模块不重复定义状态码。
 *  2. `POST /api/solid/capability`：能力闸门的 HTTP 入口。客户端在启用
 *     native-only 功能前先预检；wasm 后端明确回 `geometry-native-required`，
 *     不静默禁用、也不假装成功。
 *
 * 为什么闸门放 HTTP 层而不是 kernel：当前没有 native-only 的方法可挂在
 * kernel 上（那是 K2 的 RPC 面）；而"请求某个能力是否可用"本身就是一次
 * 协商请求，放在路由层能同时服务 UI 预检与将来的 native-only 操作入口。
 */

import {
  KERNEL_FEATURES,
  httpStatusOf,
  isKernelFeature,
  kernelFeatureTable,
  messageOf,
  requireKernelFeature,
  solidError,
} from '@building-in-one/bio-solid'
import type {
  KernelBackend,
  KernelCapabilities,
  KernelFeature,
  SolidKernelError,
  SolidKernelStatus,
} from '@building-in-one/bio-solid'

/**
 * `/api/solid/status` 成功体：worker 状态 + 后端 + 能力表。
 *
 * 顺序上先展开 `status` 再写契约字段：`status` 来自 worker，属于实现细节，
 * 不应覆盖 `backend` / `capabilities` 这类契约值（防未来字段撞名）。
 */
export function solidStatusBody(
  status: SolidKernelStatus,
  capabilities: KernelCapabilities,
): Record<string, unknown> {
  return {
    ...status,
    ok: true,
    backend: capabilities.backend,
    capabilities,
    features: kernelFeatureTable(capabilities),
  }
}

/** `POST /api/solid/capability` 的决策结果（成功带能力项/后端，失败带契约错误）。 */
export type CapabilityCheckResult =
  | {
      readonly ok: true
      readonly feature: KernelFeature
      readonly backend: KernelBackend
    }
  | { readonly ok: false; readonly error: SolidKernelError }

/**
 * 能力预检。
 *
 * 请求体 `{feature}`：
 * - 未知/缺失能力项 → 400 `solid-invalid-parameter`（拼错能力名不能当成"不能用"）；
 * - 能力可用 → 放行；
 * - native-only 且当前是 wasm → 503 `geometry-native-required`（由
 *   `bio-solid` 的 {@link requireKernelFeature} 统一判定）；
 * - 后端未绑定的能力 → 503 `solid-kernel-unavailable`。
 */
export function checkCapability(
  capabilities: KernelCapabilities,
  body: unknown,
): CapabilityCheckResult {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return capabilityFailure(
      solidError('solid-invalid-parameter', '请求体必须是 JSON 对象 {feature}', 'body'),
    )
  }
  const feature = (body as Record<string, unknown>)['feature']
  if (!isKernelFeature(feature)) {
    return capabilityFailure(
      solidError(
        'solid-invalid-parameter',
        `未知能力项：${messageOf(feature)}（可选 ${KERNEL_FEATURES.join(' / ')}）`,
        'feature',
      ),
    )
  }
  const gate = requireKernelFeature(capabilities, feature)
  if (gate !== null) return capabilityFailure(gate)
  return { ok: true, feature, backend: capabilities.backend }
}

/** 决策结果的 HTTP 状态码（错误码映射的唯一出处仍是 `httpStatusOf`）。 */
export function capabilityStatusOf(result: CapabilityCheckResult): number {
  return result.ok ? 200 : httpStatusOf(result.error.code)
}

function capabilityFailure(error: SolidKernelError): CapabilityCheckResult {
  return { ok: false, error }
}
