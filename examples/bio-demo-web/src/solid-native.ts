/**
 * 原生 OCCT sidecar 工厂（K2）。
 *
 * 定位见 ADR-0054 §3：wasm 与 native 是**同一 `SolidKernel` 契约的两个后端**，
 * 上层只经 `SolidKernelFactory` 切换。K2 已落真实传输（`@zhuoju36/bio-occt-native`
 * 的 `NativeOcctSidecar`：spawn / NDJSON 握手 / session / 超时与崩溃重启），
 * 因此默认探测不再写死"未实现"，而是真的起进程握手。
 *
 * `create()` 仍以 `geometry-native-unavailable` 拒绝：K2 只实现最小几何
 * （箱/球/倒圆角、B 样条控制网、未修剪面），完整 `SolidKernel` 的 body /
 * 曲线 / 曲面 / 布尔 / IO 方法面在 K3。返回一个"接口全有但多半假成功"的
 * 内核比明确失败更危险。
 *
 * 三条约束：
 *
 *  1. `create()` 失败必须是 `geometry-native-unavailable`，**不回退 wasm**：
 *     部署方要的是原生内存/并发，悄悄换后端会让"配置生效了吗"无法判断；
 *  2. 探测（`probe()`）不抛异常：失败是**值**（`{ok:false, reason}`），
 *     工厂选择与状态端点可以把它原样写进日志/响应；
 *  3. 探测握手可注入（测试）；默认实现真的 spawn + handshake，不能把
 *     "文件存在"当成"后端可用"。
 */

import { existsSync } from 'node:fs'

import { messageOf, solidError } from '@zhuoju36/bio-solid'
import type { SolidKernel, SolidKernelFactory } from '@zhuoju36/bio-solid'
import { probeNativeSidecar as probeWithClient } from '@zhuoju36/bio-occt-native'
import type { NativeSidecarCapabilities } from '@zhuoju36/bio-occt-native'

/** 原生 sidecar 可执行文件的环境变量。 */
export const NATIVE_BIN_ENV = 'BIO_OCCT_NATIVE_BIN'

/** 探测握手结果。失败是值（不抛），原因必须可直接展示。 */
export interface NativeProbeResult {
  readonly ok: boolean
  /** 失败原因（中文）；`ok=true` 时省略。 */
  readonly reason?: string
  /** sidecar 报告的 OCCT 版本（可选，写进溯源）。 */
  readonly occtVersion?: string
  /** 线协议版本（K2 固定 1）。 */
  readonly protocolVersion?: number
  /** sidecar 自报能力（最小几何 + `solidKernel` 是否已绑定）。 */
  readonly capabilities?: NativeSidecarCapabilities
  /**
   * 能力边界：`minimal` = K2 只提供最小几何（完整 `SolidKernel` 在 K3）；
   * `solid-kernel` = 已能作为完整后端。
   *
   * 注入的探测（K1 测试/测试替身）可以不给：缺省按 `solid-kernel` 处理，
   * 避免把"测试没声明"误判成"后端不完整"。
   */
  readonly contract?: 'minimal' | 'solid-kernel'
}

/**
 * 探测握手：给定 sidecar 路径，返回是否可用。
 *
 * 实现应自吞异常；{@link NativeOcctKernelFactory.probe} 仍会兜底，因为注入的
 * 实现（测试替身 / 未完成的 K2 传输）抛错不应让 auto 选择整体崩掉。
 */
export type NativeProbe = (binPath: string) => Promise<NativeProbeResult>

/** 原生后端的配置指引：失败信息里原样给用户看。 */
export const NATIVE_SETUP_HINT =
  `原生 OCCT 后端需要 sidecar 可执行文件：设置 ${NATIVE_BIN_ENV} 指向它，` +
  '并保证可执行、探测握手成功；只用 wasm 时保持 BIO_GEOMETRY_RUNTIME=auto（默认）或不设置。'

/**
 * 默认探测：真的 spawn sidecar 并完成 handshake。
 *
 * 为什么不用"文件存在就算可用"：那样 auto 会在只放了一个占位文件时选中
 * native，直到第一个几何请求才 503——把配置错误推迟到运行期，且看起来像随机
 * 故障。探测必须回答"握手成功了吗"，不能只回答"文件在不在"。
 *
 * K2 的 sidecar 只承诺最小几何（`capabilities.solidKernel=false`），因此结果
 * 里带 `contract:'minimal'`：`auto` 会据此继续用 wasm，而不是选一个还跑不了
 * 完整 `SolidKernel` 的后端。
 */
export async function probeNativeSidecarHandshake(
  binPath: string,
): Promise<NativeProbeResult> {
  const result = await probeWithClient(binPath)
  if (!result.ok) {
    return { ok: false, reason: result.reason ?? '原生 OCCT sidecar 握手失败（原因未知）' }
  }
  return {
    ok: true,
    ...(result.occtVersion === undefined ? {} : { occtVersion: result.occtVersion }),
    ...(result.protocolVersion === undefined
      ? {}
      : { protocolVersion: result.protocolVersion }),
    ...(result.capabilities === undefined ? {} : { capabilities: result.capabilities }),
    contract: result.capabilities?.solidKernel === true ? 'solid-kernel' : 'minimal',
  }
}

/** 工厂选项（全部可注入，便于单测不碰进程/文件系统）。 */
export interface NativeOcctKernelFactoryOptions {
  /** sidecar 路径；缺省读 `BIO_OCCT_NATIVE_BIN`（空字符串视为未设置）。 */
  readonly binPath?: string
  /** 注入探测握手；缺省 {@link probeNativeSidecarHandshake}。 */
  readonly probe?: NativeProbe
  /** 文件存在判断（测试注入）。 */
  readonly exists?: (path: string) => boolean
}

/**
 * 原生 OCCT 内核工厂（K1 骨架）。
 *
 * `name` 写进溯源，与 wasm 工厂的 `occt-wasm` 区分；`create()` 在 RPC 落地前
 * 一定以 `geometry-native-unavailable` 拒绝，绝不返回"空壳内核"。
 */
export class NativeOcctKernelFactory implements SolidKernelFactory {
  readonly name = 'occt-native'
  readonly #binPath: string | undefined
  readonly #probe: NativeProbe
  readonly #exists: (path: string) => boolean

  constructor(options: NativeOcctKernelFactoryOptions = {}) {
    this.#binPath = resolveNativeBinPath(options.binPath)
    this.#probe = options.probe ?? probeNativeSidecarHandshake
    this.#exists = options.exists ?? existsSync
  }

  /** 解析后的 sidecar 路径（诊断用；不 spawn）。 */
  get binPath(): string | undefined {
    return this.#binPath
  }

  /**
   * 探测 sidecar 是否可用（不抛）。
   *
   * 返回**值**而不是抛错：auto 需要"失败 → 用 wasm（并记录原因）"，native
   * 需要"失败 → geometry-native-unavailable（报原因）"；错误映射留在调用方，
   * 探测本身只负责回答事实。
   */
  async probe(): Promise<NativeProbeResult> {
    if (this.#binPath === undefined) {
      return { ok: false, reason: `未设置 ${NATIVE_BIN_ENV}（原生 sidecar 路径）` }
    }
    if (!this.#exists(this.#binPath)) {
      return { ok: false, reason: `${NATIVE_BIN_ENV}=${this.#binPath} 不存在` }
    }
    try {
      return await this.#probe(this.#binPath)
    } catch (error) {
      return { ok: false, reason: `探测握手失败：${messageOf(error)}` }
    }
  }

  /**
   * 创建原生内核会话。
   *
   * K2 在探测通过后仍以 `geometry-native-unavailable` 结束：传输与最小几何
   * 已可用，但完整 `SolidKernel` 方法面在 K3。返回一个"接口全有但每个方法
   * 都假成功"的内核比明确报错更危险。
   */
  async create(): Promise<SolidKernel> {
    const probed = await this.probe()
    if (!probed.ok) {
      throw solidError(
        'geometry-native-unavailable',
        `原生 OCCT 后端不可用：${probed.reason ?? '原因未知'}。${NATIVE_SETUP_HINT}`,
      )
    }
    // K2 的传输/最小几何客户端是 `@zhuoju36/bio-occt-native` 的
    // `NativeOcctSidecar`（直接使用），这里不把它硬塞进 SolidKernel 形状。
    // 阻塞原因：完整 SolidKernel（body/curve/surface/brep/IO）适配是 K3。
    // 解除条件：K3 用 sidecar 的最小几何 + 新增曲线/曲面/布尔映射补齐契约测试。
    throw solidError(
      'geometry-native-unavailable',
      `原生 OCCT sidecar 握手成功${probed.occtVersion === undefined ? '' : `（OCCT ${probed.occtVersion}）`}，` +
        '但 K2 只实现最小几何客户端（NativeOcctSidecar）；完整 SolidKernel 适配在 K3。' +
        'K2 可直接使用 @zhuoju36/bio-occt-native 做箱/球/倒圆角与控制网验证；' +
        '完整三维功能请先用 BIO_GEOMETRY_RUNTIME=wasm 或 auto。',
    )
  }
}

function resolveNativeBinPath(binPath: string | undefined): string | undefined {
  const raw = binPath ?? process.env[NATIVE_BIN_ENV]
  return raw === undefined || raw.trim().length === 0 ? undefined : raw.trim()
}
