/**
 * 原生 OCCT sidecar 工厂骨架（K1）。
 *
 * 定位见 ADR-0054 §3：wasm 与 native 是**同一 `SolidKernel` 契约的两个后端**，
 * 上层只经 `SolidKernelFactory` 切换。K1 只落"能不能用"的判定（探测）与可读
 * 失败；真正的 RPC 传输（启动 sidecar、CBOR / Unix socket、崩溃重启）在 K2，
 * 见 `create()` 末尾的 TODO。
 *
 * 三条约束：
 *
 *  1. `create()` 失败必须是 `geometry-native-unavailable`，**不回退 wasm**：
 *     部署方要的是原生内存/并发，悄悄换后端会让"配置生效了吗"无法判断；
 *  2. 探测（`probe()`）不抛异常：失败是**值**（`{ok:false, reason}`），
 *     工厂选择与状态端点可以把它原样写进日志/响应；
 *  3. 探测握手可注入（测试与 K2 的 RPC 实现），默认实现明确报告"尚未实现"，
 *     不能把"文件存在"当成"后端可用"。
 */

import { existsSync } from 'node:fs'

import { messageOf, solidError } from '@zhuoju36/bio-solid'
import type { SolidKernel, SolidKernelFactory } from '@zhuoju36/bio-solid'

/** 原生 sidecar 可执行文件的环境变量。 */
export const NATIVE_BIN_ENV = 'BIO_OCCT_NATIVE_BIN'

/** 探测握手结果。失败是值（不抛），原因必须可直接展示。 */
export interface NativeProbeResult {
  readonly ok: boolean
  /** 失败原因（中文）；`ok=true` 时省略。 */
  readonly reason?: string
  /** sidecar 报告的 OCCT 版本（可选，写进溯源）。 */
  readonly occtVersion?: string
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
 * K1 的默认探测：RPC 握手尚未实现（K2），所以明确回答"不可用"。
 *
 * 为什么不用"文件存在就算可用"：那样 auto 会在只放了一个占位文件时选中
 * native，直到第一个几何请求才 503——把配置错误推迟到运行期，且看起来像随机
 * 故障。探测必须回答"握手成功了吗"，不能只回答"文件在不在"。
 */
export async function probeNativeSidecarUnavailable(): Promise<NativeProbeResult> {
  return { ok: false, reason: '原生 OCCT sidecar 的 RPC 探测握手尚未实现（K2）' }
}

/** 工厂选项（全部可注入，便于单测不碰进程/文件系统）。 */
export interface NativeOcctKernelFactoryOptions {
  /** sidecar 路径；缺省读 `BIO_OCCT_NATIVE_BIN`（空字符串视为未设置）。 */
  readonly binPath?: string
  /** 注入探测握手；缺省 {@link probeNativeSidecarUnavailable}。 */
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
    this.#probe = options.probe ?? probeNativeSidecarUnavailable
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
   * K1 在探测通过后仍以 `geometry-native-unavailable` 结束：RPC 未实现，
   * 返回一个"接口全有但每个方法都假成功"的内核比明确报错更危险。
   */
  async create(): Promise<SolidKernel> {
    const probed = await this.probe()
    if (!probed.ok) {
      throw solidError(
        'geometry-native-unavailable',
        `原生 OCCT 后端不可用：${probed.reason ?? '原因未知'}。${NATIVE_SETUP_HINT}`,
      )
    }
    // TODO(K2)：探测通过后在这里启动 sidecar、建立 RPC 传输（CBOR / Unix socket）
    // 并构造实现 SolidKernel（以及 Geo*Kernel）的客户端。
    // 阻塞原因：K1 只做能力协商与工厂骨架，sidecar 二进制与协议未落地。
    // 解除条件：K2 的 RPC 传输 + 原生 OCCT 构建可运行。
    throw solidError(
      'geometry-native-unavailable',
      '原生 OCCT sidecar 探测通过，但 RPC 传输尚未实现（K2）；' +
        'K1 只提供工厂骨架，请先用 BIO_GEOMETRY_RUNTIME=wasm 或 auto。',
    )
  }
}

function resolveNativeBinPath(binPath: string | undefined): string | undefined {
  const raw = binPath ?? process.env[NATIVE_BIN_ENV]
  return raw === undefined || raw.trim().length === 0 ? undefined : raw.trim()
}
