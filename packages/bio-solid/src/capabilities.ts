/**
 * 后端能力表与能力闸门（纯函数，零依赖）。
 *
 * ## 为什么放在契约层
 *
 * "该功能要不要原生后端"是**跨后端的分类**，不是某个实现的细节：wasm 与
 * 未来的 native 必须给出同一张表，HTTP/UI 才能用同一套判断。把分类写在
 * demo 的某个工厂里，第二个后端出现时必然漂移。
 *
 * ## 三条口径
 *
 *  1. **能力可用 → 放行**；不可用时**按分类**返回明确错误，不静默降级；
 *  2. native-only 的分类是静态的（{@link NATIVE_ONLY_FEATURES}），不随后端
 *     是否已实现而改变；
 *  3. 表驱动：{@link KERNEL_FEATURES} 的每一项都必须能查到状态，
 *     新增能力项时漏加表项会被类型检查/测试发现。
 */

import { solidError } from './errors.ts'
import { KERNEL_FEATURES, NATIVE_ONLY_FEATURES } from './types.ts'
import type {
  KernelCapabilities,
  KernelFeature,
  NativeOnlyFeature,
  SolidKernelError,
} from './types.ts'

/**
 * wasm 后端能力表。
 *
 * `occtVersion` 由调用方传入（worker 启动前是 `opencascade.js@unknown`）。
 * 四项 native-only 能力恒为 false：它们不在 ADR-0054 的 wasm 范围里，
 * 报"不支持"会误导调用方去查参数，正确处置是提示换后端。
 */
export function wasmKernelCapabilities(occtVersion: string): KernelCapabilities {
  return {
    backend: 'wasm',
    occtVersion,
    curve: true,
    surface: true,
    brep: true,
    surfaceControlNet: false,
    trimHistory: false,
    untrim: false,
    surfaceBlend: false,
    nativeOnly: [...NATIVE_ONLY_FEATURES],
  }
}

/**
 * 原生后端能力表（K1 骨架；K2 按 sidecar 实际绑定逐项打开）。
 *
 * 基础三项先报 true：这是**契约承诺**而不是已实现声明——原生后端必须能跑
 * 同一套 `SolidKernel` 基础 curve/surface 合约测试（见 demo 的
 * `solid-kernel-contract.ts`），否则不能被称为同一契约的后端。
 * native-only 四项在 K2 完成前保持 false，能力闸门会明确回
 * `solid-kernel-unavailable`（已换 native 但该构建还没绑功能），不会假装可用。
 */
export function nativeKernelCapabilities(occtVersion: string): KernelCapabilities {
  return {
    backend: 'native',
    occtVersion,
    curve: true,
    surface: true,
    brep: true,
    surfaceControlNet: false,
    trimHistory: false,
    untrim: false,
    surfaceBlend: false,
    nativeOnly: [...NATIVE_ONLY_FEATURES],
  }
}

/** 是否是已知能力项（对 `unknown` 输入安全，不抛）。 */
export function isKernelFeature(value: unknown): value is KernelFeature {
  return typeof value === 'string' && (KERNEL_FEATURES as readonly string[]).includes(value)
}

/** 是否是 native-only 能力项（对 `unknown` 输入安全，不抛）。 */
export function isNativeOnlyFeature(value: unknown): value is NativeOnlyFeature {
  return typeof value === 'string' && (NATIVE_ONLY_FEATURES as readonly string[]).includes(value)
}

/** 能力项在当前后端是否可用。 */
export function kernelFeatureAvailable(
  capabilities: KernelCapabilities,
  feature: KernelFeature,
): boolean {
  return capabilities[feature]
}

/** 能力表的 HTTP/UI 视图（固定按 {@link KERNEL_FEATURES} 顺序）。 */
export interface KernelFeatureStatus {
  readonly feature: KernelFeature
  readonly available: boolean
  readonly nativeOnly: boolean
}

/**
 * 能力表 → 有序视图。
 *
 * 用显式视图而不是让调用方自己 `capabilities[feature]`：前端拿到的 JSON
 * 需要稳定的顺序与 `nativeOnly` 标注；把分类逻辑留在契约层，UI 不复制。
 */
export function kernelFeatureTable(
  capabilities: KernelCapabilities,
): readonly KernelFeatureStatus[] {
  return KERNEL_FEATURES.map((feature) => ({
    feature,
    available: capabilities[feature],
    nativeOnly: isNativeOnlyFeature(feature),
  }))
}

/**
 * 能力闸门：可用返回 `null`，否则返回应原样抛给调用方的契约错误。
 *
 * 决策表（表驱动，不静默回退）：
 *
 * | 能力可用 | 是 native-only | 当前后端 | 结果 |
 * |---|---|---|---|
 * | 是 | — | — | 放行 |
 * | 否 | 是 | wasm | `geometry-native-required`（503） |
 * | 否 | 是 | native | `solid-kernel-unavailable`（503，该构建未绑功能） |
 * | 否 | 否 | 任意 | `solid-kernel-unavailable`（503） |
 *
 * `field` 固定为 `'feature'`：HTTP 请求里能力项就叫这个字段，前端能直接高亮。
 */
export function requireKernelFeature(
  capabilities: KernelCapabilities,
  feature: KernelFeature,
): SolidKernelError | null {
  if (capabilities[feature]) return null
  if (isNativeOnlyFeature(feature) && capabilities.backend !== 'native') {
    return solidError(
      'geometry-native-required',
      `能力 ${feature}（${kernelFeatureLabel(feature)}）需要原生 OCCT 后端；` +
        `当前后端是 ${capabilities.backend}。` +
        '设置 BIO_GEOMETRY_RUNTIME=native 并保证 BIO_OCCT_NATIVE_BIN 可探测通过后再试。',
      'feature',
    )
  }
  return solidError(
    'solid-kernel-unavailable',
    `后端 ${capabilities.backend} 未提供能力 ${feature}（${kernelFeatureLabel(feature)}，构建未绑定该功能）；` +
      '检查后端版本/构建配置，不要按参数错误排查。',
    'feature',
  )
}

/** 能力项的展示名（错误信息/UI 标签共用，避免各处拼字符串）。 */
export function kernelFeatureLabel(feature: KernelFeature): string {
  switch (feature) {
    case 'curve':
      return '精确曲线'
    case 'surface':
      return '曲面构造'
    case 'brep':
      return 'B-rep 编辑'
    case 'surfaceControlNet':
      return '曲面控制网'
    case 'trimHistory':
      return '修剪历史'
    case 'untrim':
      return '反修剪'
    case 'surfaceBlend':
      return '曲面混合'
  }
}
