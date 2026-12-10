/**
 * 几何后端运行时选择（K1/K3/P316）：
 * `BIO_GEOMETRY_RUNTIME=auto|wasm|native|geom`。
 *
 * ## 规则（ADR-0054 的"多后端、同一契约"落地点）
 *
 * - `wasm`：显式选 wasm，**不探测**原生（配置了 sidecar 也不用）；
 * - `auto`（缺省）：原生探测通过 → native，否则 wasm。回退是 auto 的**约定**，
 *   但原因必须写进 `reason` 并在启动日志/状态里可见——不是静默降级。
 *   **`auto` 不选 geom**：geom 是显式实验后端，只有显式 `geom` 才用；
 * - `native`：原生探测失败 → `geometry-native-unavailable`，**不回退**；
 * - `geom`：选 geom-rs 的 `geom-sidecar --model` 会话。二进制在**第一次请求**
 *   时才解析/启动（与 wasm 懒启动同理），失败以 `solid-kernel-unavailable`
 *   返回可读原因，不回退 wasm。
 *
 * ## 为什么选择是 `async`
 *
 * "原生可用"不是"文件存在"，而是握手成功（进程能起、协议能应答）。K1 用
 * 注入的探测实现（见 `solid-native.ts`）；K2 换成真实 RPC 握手，本模块与
 * 调用方不用改。
 *
 * ## 与 `createSolidKernelClientFromEnv` 的关系
 *
 * 后者只构造 wasm 客户端，不理解运行时选择；服务端必须走本模块，否则
 * `BIO_GEOMETRY_RUNTIME` 会被忽略（等于静默回退）。两者共用
 * `solidKernelClientOptionsFromEnv` 解析 `BIO_SOLID_*`。
 */

import { solidError } from '@building-in-one/bio-solid'

import { GEOM_SIDECAR_BIN_ENV, GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'

import { SolidKernelClientFactory, solidKernelClientOptionsFromEnv } from './solid-kernel.ts'
import type { SolidKernelClientOptions } from './solid-kernel.ts'
import { NATIVE_BIN_ENV, NATIVE_SETUP_HINT, NativeOcctKernelFactory } from './solid-native.ts'
import type { NativeProbe } from './solid-native.ts'

/** 运行时选择环境变量。 */
export const GEOMETRY_RUNTIME_ENV = 'BIO_GEOMETRY_RUNTIME'

/** 可选值；`auto` 是缺省（且不选 geom）。 */
export const GEOMETRY_RUNTIMES = ['auto', 'wasm', 'native', 'geom'] as const
export type GeometryRuntime = (typeof GEOMETRY_RUNTIMES)[number]

type Env = Readonly<Record<string, string | undefined>>

/** 选择参数（测试注入 env / 探测 / 文件系统）。 */
export interface GeometryKernelSelectionOptions {
  readonly env?: Env
  /** 注入原生探测握手（测试 / K2）。 */
  readonly probe?: NativeProbe
  /** 文件存在判断（测试注入）。 */
  readonly exists?: (path: string) => boolean
  /** wasm 工厂选项；缺省从 `env` 的 `BIO_SOLID_*` 解析。 */
  readonly wasmOptions?: SolidKernelClientOptions
}

/**
 * 选择结果（判别联合）。
 *
 * 用 `backend` 判别而不是让调用方 `instanceof` 猜：服务端/测试拿到结果后
 * 能直接按后端分支，且两个后端的工厂类型各自精确（不用交叉断言）。
 * `reason` 必须能解释"为什么不是另一个后端"。
 */
export type GeometryKernelSelection =
  | {
      readonly runtime: GeometryRuntime
      readonly backend: 'wasm'
      readonly factory: SolidKernelClientFactory
      readonly reason: string
    }
  | {
      readonly runtime: GeometryRuntime
      readonly backend: 'native'
      readonly factory: NativeOcctKernelFactory
      readonly reason: string
    }
  | {
      readonly runtime: 'geom'
      readonly backend: 'geom'
      readonly factory: GeomRustKernelFactory
      readonly reason: string
    }

/**
 * 解析运行时枚举。
 *
 * 缺省/空串 → `auto`；大小写与首尾空白宽容（env 常被手写）。未知值直接报
 * `solid-invalid-parameter` 而不是默默当 auto：拼错 `BIO_GEOMETRY_RUNTIME=nativ`
 * 却跑到 wasm，是最难排查的一类部署错误。
 */
export function parseGeometryRuntime(raw: string | undefined): GeometryRuntime {
  const value = (raw ?? '').trim().toLowerCase()
  if (value.length === 0) return 'auto'
  switch (value) {
    case 'auto':
    case 'wasm':
    case 'native':
    case 'geom':
      return value
    default:
      throw solidError(
        'solid-invalid-parameter',
        `未知的 ${GEOMETRY_RUNTIME_ENV}=${String(raw)}（可选 auto / wasm / native / geom；缺省 auto）`,
      )
  }
}

/**
 * 选择几何后端工厂。
 *
 * 失败只发生在 `runtime=native` 且原生不可用时（返回
 * `geometry-native-unavailable`）；`auto` 的探测失败是正常分支，进 `reason`。
 */
export async function selectGeometryKernel(
  options: GeometryKernelSelectionOptions = {},
): Promise<GeometryKernelSelection> {
  const env = options.env ?? process.env
  const runtime = parseGeometryRuntime(env[GEOMETRY_RUNTIME_ENV])
  const wasmOptions = options.wasmOptions ?? solidKernelClientOptionsFromEnv(env)

  if (runtime === 'wasm') {
    return {
      runtime,
      backend: 'wasm',
      factory: new SolidKernelClientFactory(wasmOptions),
      reason: `${GEOMETRY_RUNTIME_ENV}=wasm：显式选择 wasm 后端`,
    }
  }

  // geom 是**显式**后端：auto 不选它（保持 wasm 默认），也绝不把 native 的
  // 探测失败回退到 geom。二进制发现/启动推迟到第一次请求（懒启动）。
  if (runtime === 'geom') {
    return {
      runtime,
      backend: 'geom',
      factory: new GeomRustKernelFactory({ env }),
      reason:
        `${GEOMETRY_RUNTIME_ENV}=geom：显式选择 geom-rs 后端（geom-sidecar --model）；` +
        `二进制按 ${GEOM_SIDECAR_BIN_ENV} 或构建产物发现在首次请求时启动`,
    }
  }

  const nativeBin = env[NATIVE_BIN_ENV]
  const nativeFactory = new NativeOcctKernelFactory({
    // 显式传空串而不是省略：省略会让工厂回退读 process.env，`env` 注入就失去
    // 意义（测试/多租户会读到宿主机上的 sidecar 路径）。
    binPath: nativeBin ?? '',
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    ...(options.exists === undefined ? {} : { exists: options.exists }),
  })
  const probed = await nativeFactory.probe()

  // `native` 显式指定时尊重配置（工厂 create 返回 K3 内核，未绑定的扩展
  // 方法会明确拒绝）；`auto` 不能选一个还跑不了完整 SolidKernel 核心的后端：
  // 旧 sidecar 仍报 `contract:'minimal'`，此时继续用 wasm，并把原因写进
  // reason；K3 完整 sidecar 报 `solidKernel=true`，auto 才会选 native。
  if (probed.ok && (runtime === 'native' || probed.contract !== 'minimal')) {
    return {
      runtime,
      backend: 'native',
      factory: nativeFactory,
      reason:
        `${GEOMETRY_RUNTIME_ENV}=${runtime}：原生后端探测通过` +
        (probed.occtVersion === undefined ? '' : `（${probed.occtVersion}）`) +
        (probed.contract === 'minimal' ? '（旧 sidecar：只绑控制网/未修剪面，完整 SolidKernel 核心未绑定）' : ''),
    }
  }

  if (runtime === 'auto') {
    const detail =
      probed.ok
        ? 'sidecar 可握手，但只绑定控制网/未修剪面（旧 sidecar / 旧 binary；完整 SolidKernel 核心未绑定）'
        : `原生后端不可用（${probed.reason ?? '原因未知'}）`
    return {
      runtime,
      backend: 'wasm',
      factory: new SolidKernelClientFactory(wasmOptions),
      reason:
        `${GEOMETRY_RUNTIME_ENV}=auto：${detail}，` +
        '按 auto 约定使用 wasm（原因在此记录，非静默降级）',
    }
  }

  throw solidError(
    'geometry-native-unavailable',
    `${GEOMETRY_RUNTIME_ENV}=native，但原生 OCCT 后端不可用：${probed.reason ?? '原因未知'}。${NATIVE_SETUP_HINT}`,
  )
}
