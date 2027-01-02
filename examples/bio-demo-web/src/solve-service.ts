/**
 * worker 内的**最小求解环境**（P9）——与主线程等价的那一份装配。
 *
 * 这里只做三件事：
 *
 *  1. 把 femrs 的 Node 目标产物**预先加载**一次（失败要给可操作消息，不能等
 *     第一次求解才炸）；
 *  2. 用**同一批注册表类**构造 `StructWorkbench`（不经过 cordis：worker 里没有
 *     插件容器，而 `StructWorkbench` 本来就是可独立驱动的编排实现）；
 *  3. 按主线程随请求传入的纯数据特化描述符重建最小 `StructSpecialization`
 *     （ADR-0085）：worker 不 import 任何特化插件，`check()` 仍与主线程一致。
 *
 * ## 为什么特化必须与主线程一致
 *
 * `StructWorkbench.check()` 用特化注册表校验文档：分组种类未登记 →
 * `group-kind-unknown`，项目声明的特化未装配 → `specialization-missing`。
 * 这些是 warning，不阻断求解，但会改变日志与 `check()` 的结论——"worker 算出来
 * 的结果和主线程一样"就只剩数字一样、诊断不一样，不能算等价。
 * 所以 worker 启动时按主线程给的 id 逐项核对（见 `solve-worker.ts`）。
 *
 * ## 与主线程的差别（有意保留）
 *
 * 主线程还有指标 / 验算 / 库 / 组合生成器注册表（规范插件往里登记）。它们
 * **不参与 `run()`**：`run()` 只用特化做文档检查、用求解器注册表选求解器。
 * 这里给出空注册表而不是复制主线程的全部能力——worker 不解验算，复制只会
 * 让"worker 环境"变成第二个装配根。真需要验算时应另开任务，而不是顺手在这里加。
 */

import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

import {
  CheckRegistry,
  LibraryRegistryImpl,
  MetricRegistry,
  StructSpecializationRegistry,
  StructSolverRegistryImpl,
} from '@building-in-one/bio-struct-analysis'
import type { StructSpecialization } from '@building-in-one/bio-struct-analysis'
import { StructWorkbench } from '@building-in-one/bio-plugin-struct-workbench'
import {
  FemrsNativeBackend,
  FemrsSolver,
  WasmFemrsBackend,
  createNodeLoader,
} from '@building-in-one/bio-struct-solver-femrs'
import type {
  FemrsBackend,
  FemrsBackendPolicy,
  FemrsModule,
  FemrsNativeBackendStatus,
} from '@building-in-one/bio-struct-solver-femrs'

import { SOLVE_WORKER_SPECIALIZATION_MISSING } from './solve-worker-protocol.ts'
import type { SerializedStructSpecialization, SolveNativeStatus } from './solve-worker-protocol.ts'

/**
 * 纯数据特化描述符 → 最小 `StructSpecialization`（ADR-0085）。
 *
 * 只保留文档校验所需的 `id` / `label` / `groupKinds[].{kind,label,attributes}`：
 * `StructWorkbench.check()` 与派生链路从不调用 `GroupKindSpec.resolve()` /
 * `propose()`（ADR-0017 §一§四不变量），所以这里给空实现即可。这样 worker
 * 不必执行任意外部插件代码，也能对任意第三方特化得到与主线程相同的诊断。
 */
function specializationFromDescriptor(
  descriptor: SerializedStructSpecialization,
): StructSpecialization {
  return {
    id: descriptor.id,
    label: descriptor.label,
    ...(descriptor.groupKinds === undefined
      ? {}
      : {
          groupKinds: descriptor.groupKinds.map((groupKind) => ({
            kind: groupKind.kind,
            label: groupKind.label,
            attributes: groupKind.attributes,
            resolve: () => [],
          })),
        }),
  }
}

/** 求解内核不可用（缺产物 / 不是 Node 目标 / 加载报错）。消息必须可操作。 */
export class SolveKernelUnavailableError extends Error {
  override readonly name = 'SolveKernelUnavailableError'

  constructor(message: string) {
    super(message)
  }
}

/** 任意异常 → 一行可读文本（`String` 对畸形对象可能抛，这里不冒险）。 */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return '<无法显示的错误>'
  }
}

/**
 * 加载 femrs 的 Node 目标产物。
 *
 * 与 `createNodeLoader` 的分工：它负责 require + 形状检查；本函数负责
 * **先看文件在不在**，并把失败翻译成"缺什么、怎么补"。直接把
 * `MODULE_NOT_FOUND` 原样抛给用户，界面上只会看到一句 `Cannot find module`，
 * 既不说是哪个内核，也不说怎么构建。
 */
export async function loadFemrsModule(modulePath: string): Promise<FemrsModule> {
  if (!modulePath || modulePath.trim() === '') {
    throw new SolveKernelUnavailableError(
      '未配置求解内核（femrs）。请安装结构工作台自带的求解组件，或联系管理员。',
    )
  }
  const path = isAbsolute(modulePath) ? modulePath : resolve(process.cwd(), modulePath)
  if (!existsSync(path)) {
    throw new SolveKernelUnavailableError(
      `找不到求解内核：${path}。` +
        '请重新安装结构工作台，或联系管理员生成求解内核。',
    )
  }
  try {
    return await createNodeLoader({ modulePath: path })()
  } catch (error) {
    throw new SolveKernelUnavailableError(
      `加载求解内核失败：${path}：${messageOf(error)}。` +
        '求解组件可能不完整或版本不匹配；请重新安装结构工作台，或联系管理员。',
    )
  }
}

/** 一个可独立求解的工作台。 */
export interface SolveService {
  readonly service: StructWorkbench
  /** 已登记的特化 id（供一致性核对，顺序 = 登记顺序）。 */
  readonly specializationIds: readonly string[]
  /** 已加载的 femrs 内核（同时暴露版本，便于日志与诊断）。 */
  readonly kernelVersion: string
  /** 原生 sidecar 后端的握手状态（含 PID；未配置时 `configured:false`）。 */
  readonly nativeStatus: SolveNativeStatus
  /** 释放原生子进程（无原生后端时为空操作；幂等）。 */
  close(): Promise<void>
}

/** 未配置原生后端时的状态。 */
const UNCONFIGURED_NATIVE_STATUS: SolveNativeStatus = {
  configured: false,
  binaryPath: null,
  ready: false,
  pid: null,
  protocolVersion: null,
  kernelVersion: null,
  sessionId: null,
  capabilities: null,
  error: null,
  errorCode: null,
}

function nativeStatusOf(status: FemrsNativeBackendStatus): SolveNativeStatus {
  return {
    configured: true,
    binaryPath: status.binaryPath,
    ready: status.ready,
    pid: status.pid,
    protocolVersion: status.protocolVersion,
    kernelVersion: status.kernelVersion,
    sessionId: status.sessionId,
    capabilities:
      status.capabilities === null
        ? null
        : {
            analysis: [...status.capabilities.analysis],
            elements: [...status.capabilities.elements],
            features: [...status.capabilities.features],
          },
    error: status.error,
    errorCode: status.errorCode,
  }
}

/**
 * 构造与主线程等价的最小求解环境。
 *
 * 内核**只加载一次**：`FemrsSolver` 的 `load` 直接返回已经加载好的模块。这样
 * 启动期就能回答"内核在不在"，而不是让第一个 `run()` 去承担一次 require +
 * WASM 初始化（那会把"环境没装好"伪装成"模型算不了"）。
 */
export async function createSolveService(options: {
  /** 可选 WASM 产物路径；当已提供 `sidecarBinaryPath` 时可省略（ADR-0080）。 */
  readonly modulePath?: string | null
  /** 原生 sidecar 二进制；null / 缺省 = 不启用 native（仅走 WASM）。 */
  readonly sidecarBinaryPath?: string | null
  /** 后端策略；缺省 auto（native-first，失败/能力不足且有 WASM 时在求解前回退 WASM）。 */
  readonly backendPolicy?: FemrsBackendPolicy
  /**
   * 主线程随请求传来的特化描述符（ADR-0085）。缺省 = 空；
   * 只登记描述符，不 import 任何特化插件实现。
   */
  readonly specializations?: readonly SerializedStructSpecialization[]
}): Promise<SolveService> {
  const normalizedModulePath = options.modulePath?.trim() || undefined
  const normalizedSidecarPath = options.sidecarBinaryPath?.trim() || undefined
  if (normalizedModulePath === undefined && normalizedSidecarPath === undefined) {
    throw new SolveKernelUnavailableError(
      '未配置求解内核：未检测到原生 femrs sidecar（@building-in-one/fem-native-* / FEMRS_SIDECAR_BIN），' +
        '且未安装可选 WASM 内核（@building-in-one/fem-wasm / FEMRS_MODULE）。',
    )
  }

  const kernel =
    normalizedModulePath === undefined ? undefined : await loadFemrsModule(normalizedModulePath)

  const native =
    normalizedSidecarPath === undefined
      ? undefined
      : new FemrsNativeBackend({ binaryPath: normalizedSidecarPath })
  if (native !== undefined) {
    // 启动期先握手一次：既让"内核在不在 / 协议版本 / 能力"能在 ready 时报告，
    // 也拿到原生子进程 PID 供宿主被强制终止时兜底清理。
    // 若同时有 WASM 回退，握手失败不阻断启动（auto 会回退 WASM）；若无 WASM 回退，
    // 则立刻抛出可操作错误并提示按需安装 @building-in-one/fem-wasm。
    try {
      await native.ensureReady()
    } catch (error) {
      if (kernel === undefined) {
        await native.close().catch(() => {})
        throw new SolveKernelUnavailableError(
          `原生 femrs sidecar 启动/握手失败（${normalizedSidecarPath}）：${messageOf(error)}。` +
            '当前未安装可选 WASM 回退包；请检查原生二进制权限/完整性，或按需执行 `npm i @building-in-one/fem-wasm`。',
        )
      }
    }
  }
  const backends: FemrsBackend[] = []
  if (native !== undefined) backends.push(native)
  if (kernel !== undefined) backends.push(new WasmFemrsBackend({ load: async () => kernel }))

  const solvers = new StructSolverRegistryImpl()
  solvers.register(
    new FemrsSolver({
      backends,
      ...(options.backendPolicy === undefined ? {} : { backendPolicy: options.backendPolicy }),
    }),
  )

  const specializations = new StructSpecializationRegistry()
  for (const descriptor of options.specializations ?? []) {
    specializations.register(specializationFromDescriptor(descriptor))
  }

  const service = new StructWorkbench({
    solvers,
    specializations,
    metrics: new MetricRegistry(),
    checks: new CheckRegistry(),
    libraries: new LibraryRegistryImpl(),
    emitDocumentChanged: () => {},
    emitResultChanged: () => {},
  })

  let kernelVersion = 'unknown'
  if (native !== undefined && native.status().ready && native.status().kernelVersion) {
    kernelVersion = native.status().kernelVersion!
  } else if (kernel !== undefined) {
    try {
      kernelVersion = kernel.version()
    } catch {
      // 内核没导出可用版本时保留 'unknown'：版本只是日志信息，不该让启动失败。
    }
  }

  return {
    service,
    specializationIds: specializations.list().map((spec) => spec.id),
    kernelVersion,
    // 动态读取：原生 sidecar 请求超时后会自动重启，PID / session 随之变化；
    // 这里不能固化成创建服务时的那一份快照。
    get nativeStatus() {
      return native === undefined ? UNCONFIGURED_NATIVE_STATUS : nativeStatusOf(native.status())
    },
    close: async () => {
      await native?.close()
    },
  }
}

/**
 * 核对求解环境的特化与主线程一致；不一致时给出可操作的差异清单。
 *
 * 为什么两种后端都要过这一关：`StructWorkbench.check()` 用特化注册表判定分组
 * 种类（`group-kind-unknown`）与项目声明的特化是否已装配
 * （`specialization-missing`）。求解环境少装一个特化，数字可能仍然一样，但
 * 诊断与日志会不同——那不能叫"等价"。
 *
 * @param subject 错误消息里怎么称呼求解环境（`求解 worker` / `求解 sidecar`）。
 */
export function assertSolveSpecializations(
  service: SolveService,
  required: readonly string[],
  subject = '求解 worker',
): void {
  const available = new Set(service.specializationIds)
  const missing = required.filter((id) => !available.has(id))
  if (missing.length === 0) return
  throw Object.assign(
    new Error(
      `${subject} 的装配缺少主线程声明的特化：${missing.join('、')}` +
        `（${subject} 已登记：${service.specializationIds.join('、') || '（无）'}）。` +
        '这会让求解环境的文档校验与主线程不一致（多出 group-kind-unknown / ' +
        'specialization-missing 警告），不能把结果当作等价。' +
        '请确认主线程把当前 profile 的特化描述符随求解请求传入（' +
        'SolveWorkerInput.specializations），或从当前 profile 里移除该特化。',
    ),
    { code: SOLVE_WORKER_SPECIALIZATION_MISSING },
  )
}
