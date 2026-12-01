/**
 * 原生 OCCT sidecar 工厂（K2/K3）。
 *
 * 定位见 ADR-0054 §3：wasm 与 native 是**同一 `SolidKernel` 契约的两个后端**，
 * 上层只经 `SolidKernelFactory` 切换。K2 落了真实传输（spawn / NDJSON 握手 /
 * session / 超时与崩溃重启）；K3 在传输之上提供
 * `@building-in-one/bio-occt-native` 的 `NativeOcctKernel`——**核心 body 契约完整**
 * 的 `SolidKernel`：create（箱/球/柱/锥）、布尔、变换、网格化、查询、
 * BREP/STL IO、dispose、status/capabilities/close 都真实绑定；曲面控制网与
 * 未修剪面走 `GeoSurfaceControlNetKernel` 扩展。曲线/曲面构造/B-rep 编辑与
 * STEP/IGES 未绑定，仍明确拒绝。
 *
 * 返回一个接口全有但每个方法都假成功的内核，比明确失败更危险；`probe()`
 * 仍用握手的 `solidKernel` 区分"完整核心"与旧的最小内核。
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

import { messageOf, solidError } from '@building-in-one/bio-solid'
import type { SolidKernelFactory } from '@building-in-one/bio-solid'
import {
  NativeOcctKernel,
  NativeOcctSidecar,
  probeNativeSidecar as probeWithClient,
} from '@building-in-one/bio-occt-native'
import type {
  NativeOcctSidecarOptions,
  NativeSidecarCapabilities,
} from '@building-in-one/bio-occt-native'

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
   * 能力边界：`minimal` = 旧 sidecar 未绑定完整 `SolidKernel` 核心（只覆盖
   * 控制网/未修剪面）；`solid-kernel` = K3 完整核心已绑定。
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
 * 旧 sidecar 可能只绑控制网/未修剪面（`capabilities.solidKernel=false`），
 * 此时结果里带 `contract:'minimal'`：`auto` 会据此继续用 wasm；K3 完整
 * sidecar 报 `solidKernel=true`，`auto` 才会选 native。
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
  /** 传给 `NativeOcctSidecar` 的超时/启动预算；缺省客户端默认值。 */
  readonly sidecarOptions?: Omit<NativeOcctSidecarOptions, 'binPath'>
  /** 注入"打开原生内核"；缺省真的 spawn sidecar + 建 session（测试用）。 */
  readonly openKernel?: (
    binPath: string,
    options: Omit<NativeOcctSidecarOptions, 'binPath'>,
  ) => Promise<NativeOcctKernel>
}

/**
 * 原生 OCCT 内核工厂（K1 骨架 → K3 完整核心）。
 *
 * `name` 写进溯源，与 wasm 工厂的 `occt-wasm` 区分。`create()` 先探测握手，
 * 再用同一份 sidecar 路径打开 `NativeOcctKernel`；失败一律
 * `geometry-native-unavailable`，绝不返回空壳内核。
 */
export class NativeOcctKernelFactory implements SolidKernelFactory {
  readonly name = 'occt-native'
  readonly #binPath: string | undefined
  readonly #probe: NativeProbe
  readonly #exists: (path: string) => boolean
  readonly #sidecarOptions: Omit<NativeOcctSidecarOptions, 'binPath'>
  readonly #openKernel: (
    binPath: string,
    options: Omit<NativeOcctSidecarOptions, 'binPath'>,
  ) => Promise<NativeOcctKernel>

  constructor(options: NativeOcctKernelFactoryOptions = {}) {
    this.#binPath = resolveNativeBinPath(options.binPath)
    this.#probe = options.probe ?? probeNativeSidecarHandshake
    this.#exists = options.exists ?? existsSync
    this.#sidecarOptions = options.sidecarOptions ?? {}
    this.#openKernel = options.openKernel ?? openNativeKernel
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
   * 创建原生内核（K3）。
   *
   * 先探测（真的 spawn + handshake），再打开一个**新的** sidecar 进程建
   * session：探测用进程会关闭，内核进程要长驻，不能复用探测的临时进程。
   * 返回的 `NativeOcctKernel` 在完整 sidecar 上已绑定 body 核心方法；旧
   * sidecar 上未绑定的方法仍会以 `solid-kernel-unavailable` 拒绝。
   *
   * 失败一律 `geometry-native-unavailable`（含探测通过但 session 建不起来），
   * 因为调用方选的是 native 后端，不能悄悄换成 wasm。
   */
  async create(): Promise<NativeOcctKernel> {
    const probed = await this.probe()
    if (!probed.ok) {
      throw solidError(
        'geometry-native-unavailable',
        `原生 OCCT 后端不可用：${probed.reason ?? '原因未知'}。${NATIVE_SETUP_HINT}`,
      )
    }
    const binPath = this.#binPath
    if (binPath === undefined) {
      // probe() 已经会因未设置路径失败；这里防御未来 probe 注入绕过路径检查。
      throw solidError(
        'geometry-native-unavailable',
        `${NATIVE_BIN_ENV} 未设置，无法打开原生内核。${NATIVE_SETUP_HINT}`,
      )
    }
    try {
      return await this.#openKernel(binPath, this.#sidecarOptions)
    } catch (error) {
      throw solidError(
        'geometry-native-unavailable',
        `原生 OCCT sidecar 握手成功${probed.occtVersion === undefined ? '' : `（OCCT ${probed.occtVersion}）`}，` +
          `但打开原生内核失败：${messageOf(error)}。${NATIVE_SETUP_HINT}`,
      )
    }
  }
}

/** 默认打开方式：新起一个长驻 client，握手后建 session，交出内核。 */
async function openNativeKernel(
  binPath: string,
  options: Omit<NativeOcctSidecarOptions, 'binPath'>,
): Promise<NativeOcctKernel> {
  const client = new NativeOcctSidecar({ binPath, ...options })
  try {
    return await NativeOcctKernel.open(client)
  } catch (error) {
    await client.close().catch(() => {
      // 打开失败时尽量回收进程；原始错误更有诊断价值。
    })
    throw error
  }
}

function resolveNativeBinPath(binPath: string | undefined): string | undefined {
  const raw = binPath ?? process.env[NATIVE_BIN_ENV]
  return raw === undefined || raw.trim().length === 0 ? undefined : raw.trim()
}
