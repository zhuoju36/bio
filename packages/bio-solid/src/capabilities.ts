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
 * 全部 native-only 能力（{@link NATIVE_ONLY_FEATURES}）恒为 false：它们不在
 * ADR-0054 的 wasm 范围里，报"不支持"会误导调用方去查参数，正确处置是提示
 * 换后端。P266 的边圆角/边混接/面反修剪三项同属这一类。
 */
export function wasmKernelCapabilities(occtVersion: string): KernelCapabilities {
  return {
    backend: 'wasm',
    occtVersion,
    curve: true,
    // P5：wasm 后端没有曲线自交检测（OCCT 也没有现成 op）。
    curveSelfIntersect: false,
    surface: true,
    brep: true,
    surfaceControlNet: false,
    trimHistory: false,
    untrim: false,
    surfaceBlend: false,
    surfaceFillet: false,
    surfaceMatch: false,
    surfaceNetwork: false,
    // P266：面级 B-rep 编辑（边圆角/边混接/面反修剪）wasm 后端都没有接线。
    brepFillet: false,
    brepBlend: false,
    brepUntrim: false,
    nativeOnly: [...NATIVE_ONLY_FEATURES],
  }
}

/**
 * geom-rs 后端能力表（P316 第四运行时）。
 *
 * `occtVersion` 位置沿用契约字段，但值是 geom-sidecar 的构建标识
 * （`geom-sidecar@0.1.0`；启动前是 `geom-sidecar@unknown`）。它**不是**
 * OCCT 版本——geom-rs 是净室实现，进程里没有 OCCT。
 *
 * 口径（按当前 `geom-sidecar --model` 实际绑定的协议面推）：
 * - `brep: true`：实体建体（box/cylinder/cone/torus）、精确布尔（union /
 *   intersection / difference）、B-rep 编辑（fillet/chamfer/shell/offset/
 *   thicken/trim/sew/chain/tessellate/两实体交线）均已绑定，§10/§11/§12；
 * - `curve: true` / `surface: true`（协议 §3–§8 接线的结果）：
 *   `GeomRustKernel` 实现 `GeoCurveKernel`（15 方法）与 `GeoSurfaceKernel`
 *   （3 方法），全部转发 sidecar `curve.*` / `surface.*`，没有 503 桩；
 * - `curveSelfIntersect: true`（P5）：协议 §12 的 `curve.self_intersect` 已
 *   绑定，`GeomCurveKernel` 实现可选接口 `GeoCurveSelfIntersectKernel`；
 * - 高级能力全部 false（geom 没有对应 op，能力闸门如实拦下）；
 *   `brepFillet` / `brepBlend` / `brepUntrim` 是 P266 的**面级**编辑接口，
 *   geom 未实现，与 `applyGeoBrep(fillet)` 不是同一能力位。
 *
 * native-only 清单与其他后端同一份分类：这些项在 geom 上不可用，能力闸门
 * 会回 `geometry-native-required`（要它们就换 native OCCT 后端）。
 */
export function geomKernelCapabilities(occtVersion: string): KernelCapabilities {
  return {
    backend: 'geom',
    occtVersion,
    // §3–§8 接线后 `GeomCurveKernel`（15 方法）/ `GeoSurfaceKernel`（3 方法）
    // 全部可用，能力表如实报 true——旧值 false 是接线前的口径。
    curve: true,
    // P5：geom 后端已绑定 `curve.self_intersect`（协议 §12）。
    curveSelfIntersect: true,
    surface: true,
    brep: true,
    surfaceControlNet: false,
    trimHistory: false,
    untrim: false,
    surfaceBlend: false,
    surfaceFillet: false,
    surfaceMatch: false,
    surfaceNetwork: false,
    brepFillet: false,
    brepBlend: false,
    brepUntrim: false,
    nativeOnly: [...NATIVE_ONLY_FEATURES],
  }
}

/**
 * 原生后端已绑定的能力项（K3）。
 *
 * 只列**当前构建真的实现了**的项；缺省一律 false。
 *
 * 为什么不像 wasm 那样把基础三项写死 true：wasm 后端是完整实现，基础三项是
 * 契约承诺；native 的 K2/K3 是按需长出来的（K3 只有 sidecar 的控制网与未修剪
 * 面），把 curve/surface/brep 写成 true 会让能力闸门放行一个没有对应方法的
 * 后端——正是"接口全有但假成功"。等 native 真正绑上曲线/曲面/B-rep 时，由
 * 实现方把对应项传 true，能力表与闸门自动一致。
 */
export type NativeKernelBindings = Partial<
  Pick<KernelCapabilities, Exclude<KernelFeature, 'curveSelfIntersect'>>
>

/**
 * 原生后端能力表。
 *
 * `bindings` 是**当前构建已绑定**的能力项（K3 的 native kernel 从 sidecar
 * 握手 `capabilities` 推导出 `surfaceControlNet` / `untrim`）。未列出的项
 * 为 false，能力闸门会明确回 `solid-kernel-unavailable`（已换 native 但该
 * 构建还没绑功能），不会假装可用。
 */
export function nativeKernelCapabilities(
  occtVersion: string,
  bindings: NativeKernelBindings = {},
): KernelCapabilities {
  return {
    backend: 'native',
    occtVersion,
    curve: bindings.curve ?? false,
    // P5：native 侧没有自交检测，恒 false（不属于可绑定的 native 能力）。
    curveSelfIntersect: false,
    surface: bindings.surface ?? false,
    brep: bindings.brep ?? false,
    surfaceControlNet: bindings.surfaceControlNet ?? false,
    trimHistory: bindings.trimHistory ?? false,
    untrim: bindings.untrim ?? false,
    surfaceBlend: bindings.surfaceBlend ?? false,
    surfaceFillet: bindings.surfaceFillet ?? false,
    surfaceMatch: bindings.surfaceMatch ?? false,
    surfaceNetwork: bindings.surfaceNetwork ?? false,
    brepFillet: bindings.brepFillet ?? false,
    brepBlend: bindings.brepBlend ?? false,
    brepUntrim: bindings.brepUntrim ?? false,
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
    case 'curveSelfIntersect':
      return '曲线自交检测'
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
      return '曲面混接'
    case 'surfaceFillet':
      return '曲面圆角'
    case 'surfaceMatch':
      return '曲面匹配'
    case 'surfaceNetwork':
      return '曲面网格'
    case 'brepFillet':
      return '边圆角'
    case 'brepBlend':
      return '边混接'
    case 'brepUntrim':
      return '面反修剪'
  }
}
