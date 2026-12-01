/**
 * 原生 OCCT sidecar 的**运行时发现**与版本/协议闸门（K4）。
 *
 * ## 发现顺序（显式优先，随包次之）
 *
 * 1. `BIO_OCCT_NATIVE_BIN`：部署方显式配置。**设置了就不静默回退**——指向
 *    一个不存在的文件时直接报错，而不是悄悄用随包路径。否则"我明明配了路径"
 *    和"实际跑的是另一个 binary"会同时成立，排查无从下手。
 * 2. 随包相对路径：发布包解压到包目录的约定位置（见
 *    `nativeSidecarCandidates`）。npm 包**不含二进制**（发布边界），所以这条
 *    只对"手工放置发布包/私有部署"生效。
 * 3. 都没有 → 可读错误：列出尝试过的每个路径与原因、给出构建/获取发布包的
 *    指引；`auto` 运行时的调用方可以把这条原因原样展示，或据此继续用 wasm。
 *
 * 本模块把"目录探测"做成注入式纯函数（`planNativeSidecarResolution` 接收
 * `exists` / `isExecutable`），单测不需要造真实目录；真正的
 * `resolveNativeSidecarBinary()` 只是把 `node:fs` 传进去。
 *
 * ## 版本/协议
 *
 * 握手里的 `protocolVersion` 必须与客户端常量相等（`parseHandshakeResult`
 * 已硬校验）；`checkNativeSidecarVersions` 额外覆盖 **OCCT 版本**与
 * "被注入的传输替身没报协议"的情形。发布包清单的 target/协议/OCCT 版本
 * 由 `packaging.ts` 的 `checkNativePackageCompatibility` 负责。
 */

import { accessSync, constants, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  NATIVE_PACKAGE_TARGETS,
  NATIVE_SIDECAR_EXECUTABLE,
} from './packaging.ts'
import type { NativePackageTarget } from './packaging.ts'
import { NATIVE_SIDECAR_PROTOCOL_VERSION } from './protocol-version.ts'
import { formatOcctVersion, occtVersionMatches, parseOcctVersion } from './version.ts'

/** 显式指定 sidecar 可执行文件的环境变量。 */
export const NATIVE_BIN_ENV = 'BIO_OCCT_NATIVE_BIN'

/** 可执行文件名（与 CMake target / 发布包一致）。 */
export const NATIVE_SIDECAR_BINARY_NAME = NATIVE_SIDECAR_EXECUTABLE

/** 构建/发布指引（错误信息里原样给出，避免"去翻文档"）。 */
export const NATIVE_DISCOVERY_HINT =
  '构建/打包见 native/occt-sidecar/README.md 与 docs/native-occt-packaging.md；' +
  `也可以在 ${NATIVE_BIN_ENV} 里直接指向自己的 bio-occt-sidecar。`

/** 目标平台 → `NativePackageTarget`；本版只发布 linux-x64。 */
export function nativeTargetOf(
  platform: string,
  arch: string,
): NativePackageTarget | null {
  const target = `${platform}-${arch}`
  return (NATIVE_PACKAGE_TARGETS as readonly string[]).includes(target)
    ? (target as NativePackageTarget)
    : null
}

/** 发现来源：显式环境变量 / 随包相对路径。 */
export type NativeSidecarSource = 'env' | 'package'

/** 一个候选路径。`label` 只用于错误信息与诊断，不参与判定。 */
export interface NativeSidecarCandidate {
  readonly path: string
  readonly source: NativeSidecarSource
  readonly label: string
}

/** 发现输入。`envValue` 必须由调用方传入（纯函数不读 process.env）。 */
export interface NativeDiscoverySpec {
  /** `BIO_OCCT_NATIVE_BIN` 的值；`undefined`/空串视为未设置。 */
  readonly envValue?: string | undefined
  /** 平台标识，缺省 `process.platform`（仅真实解析时）。 */
  readonly platform?: string
  /** 架构标识，缺省 `process.arch`（仅真实解析时）。 */
  readonly arch?: string
  /** 包根目录（`@building-in-one/bio-occt-native` 的安装目录）。 */
  readonly packageRoot?: string
}

/**
 * 按优先级生成候选路径（**不做文件探测**）。
 *
 * 随包路径的约定（解压发布包时放到包目录下）：
 *
 * ```text
 * native/bin/<target>/bio-occt-sidecar        ← 多平台并列
 * native/bin/bio-occt-sidecar                 ← 只有单平台
 * vendor/bio-occt-sidecar/<target>/bin/...
 * vendor/bio-occt-sidecar/bin/...
 * ```
 *
 * 前两条是本仓库的布局，后两条是"把发布包原样解压进 vendor/"的布局。
 * 当前平台不在支持清单（例如 darwin-arm64）时**不生成随包候选**，因为发布
 * 包根本不存在；显式 `BIO_OCCT_NATIVE_BIN` 仍然可用（用户自己的构建）。
 */
export function nativeSidecarCandidates(
  spec: NativeDiscoverySpec,
): readonly NativeSidecarCandidate[] {
  const candidates: NativeSidecarCandidate[] = []
  const envValue = spec.envValue?.trim() ?? ''
  if (envValue !== '') {
    candidates.push({
      path: envValue,
      source: 'env',
      label: `${NATIVE_BIN_ENV}（显式配置）`,
    })
  }
  const target = nativeTargetOf(
    spec.platform ?? process.platform,
    spec.arch ?? process.arch,
  )
  const root = spec.packageRoot
  if (target === null || root === undefined || root.trim() === '') return candidates
  const binary = NATIVE_SIDECAR_EXECUTABLE
  candidates.push(
    {
      path: join(root, 'native', 'bin', target, binary),
      source: 'package',
      label: `随包路径（native/bin/${target}）`,
    },
    {
      path: join(root, 'native', 'bin', binary),
      source: 'package',
      label: '随包路径（native/bin）',
    },
    {
      path: join(root, 'vendor', 'bio-occt-sidecar', target, 'bin', binary),
      source: 'package',
      label: `随包 vendor（${target}）`,
    },
    {
      path: join(root, 'vendor', 'bio-occt-sidecar', 'bin', binary),
      source: 'package',
      label: '随包 vendor（扁平）',
    },
  )
  return candidates
}

/** 单个候选的探测失败原因。 */
export type NativeSidecarAttemptProblem = 'missing' | 'not-executable'

/** 一次探测记录。 */
export interface NativeSidecarAttempt {
  readonly path: string
  readonly source: NativeSidecarSource
  readonly label: string
  readonly problem: NativeSidecarAttemptProblem
}

/** 发现结果；失败时 `reason` 是可直接展示的中文（多行）。 */
export interface NativeSidecarResolution {
  readonly ok: boolean
  readonly binPath?: string
  readonly source?: NativeSidecarSource
  readonly target?: NativePackageTarget
  /** 失败原因（`ok=true` 时省略）。 */
  readonly reason?: string
  /** 失败过的候选（`ok=true` 时为空）。 */
  readonly attempts: readonly NativeSidecarAttempt[]
}

/** 探测函数（注入：真实解析用 `node:fs`，单测用内存表）。 */
export interface NativeDiscoveryProbe {
  readonly exists: (path: string) => boolean
  readonly isExecutable: (path: string) => boolean
}

function describeAttempt(attempt: NativeSidecarAttempt): string {
  const problem =
    attempt.problem === 'missing'
      ? '不存在'
      : '存在但不可执行（chmod +x 或重新解压发布包）'
  return `${attempt.path}（${problem}）`
}

/**
 * 生成可读的发现失败原因。
 *
 * 信息顺序按"用户下一步要做什么"排：先讲试过什么，再讲怎么修，最后才提
 * "只用 wasm 就别设置这个变量"（避免让 wasm 用户以为出了故障）。
 */
export function formatNativeDiscoveryFailure(input: {
  readonly attempts: readonly NativeSidecarAttempt[]
  readonly target: NativePackageTarget | null
  readonly platform: string
  readonly arch: string
  readonly envValue: string
}): string {
  const lines: string[] = ['找不到可用的原生 OCCT sidecar 可执行文件。']
  if (input.envValue !== '') {
    lines.push(
      `  ${NATIVE_BIN_ENV}=${input.envValue} 已设置，但它不可用；` +
        '显式配置不会静默回退到随包路径（避免"配了却跑了另一个 binary"）。',
    )
  }
  if (input.attempts.length > 0) {
    lines.push('  尝试过的路径：')
    for (const attempt of input.attempts) {
      lines.push(`    - ${describeAttempt(attempt)}`)
    }
  } else if (input.target === null) {
    lines.push(
      `  当前平台 ${input.platform}-${input.arch} 没有随包发布产物` +
        `（本版只发布 ${NATIVE_PACKAGE_TARGETS.join(' / ')}）。`,
    )
  }
  lines.push('  修复方式：')
  lines.push(
    `    1) 解压发布的 bio-occt-sidecar-<version>-<target> 包，把 ` +
      `bin/${NATIVE_SIDECAR_EXECUTABLE} 的路径设到 ${NATIVE_BIN_ENV}；`,
  )
  lines.push('    2) 或从源码构建/打包（不需要系统安装 OCCT）：');
  lines.push('       node native/occt-sidecar/scripts/package-sidecar.mjs --help');
  lines.push(
    '    3) 只用 wasm 后端时不要设置 ' +
      `${NATIVE_BIN_ENV}，也不要强制 BIO_GEOMETRY_RUNTIME=native。`,
  )
  lines.push(`  ${NATIVE_DISCOVERY_HINT}`)
  return lines.join('\n')
}

/**
 * 纯函数版发现：按候选顺序探测，返回选中的路径或可读失败原因。
 *
 * 语义细节：
 *  - `BIO_OCCT_NATIVE_BIN` 是**显式配置**：文件不存在/不可执行立即失败，
 *    不继续找随包路径；
 *  - 随包候选逐个尝试：存在但不可执行时记一条尝试并继续（多平台并列布局
 *    里可能有一个坏副本、另一个可用）；
 *  - 当前平台不在支持清单且没有显式配置 → 直接失败（不生成无意义的路径）。
 */
export function planNativeSidecarResolution(
  spec: NativeDiscoverySpec & NativeDiscoveryProbe,
): NativeSidecarResolution {
  const platform = spec.platform ?? process.platform
  const arch = spec.arch ?? process.arch
  const target = nativeTargetOf(platform, arch)
  const envValue = spec.envValue?.trim() ?? ''
  const candidates = nativeSidecarCandidates({ ...spec, platform, arch })
  const attempts: NativeSidecarAttempt[] = []

  const envCandidate = candidates.find((candidate) => candidate.source === 'env')
  if (envCandidate !== undefined) {
    if (!spec.exists(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'missing' })
      return {
        ok: false,
        attempts,
        reason: formatNativeDiscoveryFailure({
          attempts,
          target,
          platform,
          arch,
          envValue,
        }),
        ...(target === null ? {} : { target }),
      }
    }
    if (!spec.isExecutable(envCandidate.path)) {
      attempts.push({ ...envCandidate, problem: 'not-executable' })
      return {
        ok: false,
        attempts,
        reason: formatNativeDiscoveryFailure({
          attempts,
          target,
          platform,
          arch,
          envValue,
        }),
        ...(target === null ? {} : { target }),
      }
    }
    return {
      ok: true,
      binPath: envCandidate.path,
      source: 'env',
      attempts: [],
      ...(target === null ? {} : { target }),
    }
  }

  if (target === null) {
    return {
      ok: false,
      attempts,
      reason: formatNativeDiscoveryFailure({
        attempts,
        target,
        platform,
        arch,
        envValue,
      }),
    }
  }

  for (const candidate of candidates) {
    if (!spec.exists(candidate.path)) {
      attempts.push({ ...candidate, problem: 'missing' })
      continue
    }
    if (!spec.isExecutable(candidate.path)) {
      attempts.push({ ...candidate, problem: 'not-executable' })
      continue
    }
    return {
      ok: true,
      binPath: candidate.path,
      source: candidate.source,
      target,
      attempts,
    }
  }

  return {
    ok: false,
    attempts,
    target,
    reason: formatNativeDiscoveryFailure({ attempts, target, platform, arch, envValue }),
  }
}

/**
 * 包根目录：`src/`（开发/测试）与 `dist/`（构建产物）的上一级都是包目录。
 */
export function defaultPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..')
}

/** 真实文件系统判定：存在且是普通文件才算候选（目录不能 spawn）。 */
function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function fileIsExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false
    accessSync(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * 真实解析：读 `BIO_OCCT_NATIVE_BIN` + 包目录约定，探测文件系统。
 *
 * 不抛异常（失败是值），调用方（客户端 `start()`）把 `reason` 翻成
 * `sidecar-missing` 错误。
 */
export function resolveNativeSidecarBinary(
  spec: NativeDiscoverySpec = {},
): NativeSidecarResolution {
  return planNativeSidecarResolution({
    ...spec,
    envValue: spec.envValue ?? process.env[NATIVE_BIN_ENV],
    packageRoot: spec.packageRoot ?? defaultPackageRoot(),
    exists: fileExists,
    isExecutable: fileIsExecutable,
  })
}

/* ─────────────────────────── 版本 / 协议闸门 ─────────────────────────── */

/** 版本问题码（稳定英文标识，便于日志/测试分支）。 */
export type NativeVersionProblemCode =
  | 'protocol-missing'
  | 'protocol-mismatch'
  | 'occt-version-missing'
  | 'occt-version-invalid'
  | 'occt-version-mismatch'

/** 一条版本问题（message 可直接展示）。 */
export interface NativeVersionProblem {
  readonly code: NativeVersionProblemCode
  readonly message: string
}

/** 版本闸门输入（握手值来自另一个程序，类型是 unknown）。 */
export interface NativeSidecarVersionCheckInput {
  /** 客户端协议版本；缺省 {@link NATIVE_SIDECAR_PROTOCOL_VERSION}。 */
  readonly clientProtocolVersion?: number
  /** 握手报告的协议版本（未校验的外部值）。 */
  readonly handshakeProtocolVersion: unknown
  /** 期望的 OCCT 版本；缺省不校验（只校验"报告了合法版本"）。 */
  readonly expectedOcctVersion?: string
  /** 握手报告的 OCCT 版本（未校验的外部值）。 */
  readonly actualOcctVersion: unknown
}

/** 版本闸门结果：`ok=false` 时 `problems` 非空。 */
export interface NativeSidecarVersionCheck {
  readonly ok: boolean
  readonly problems: readonly NativeVersionProblem[]
}

/**
 * 校验握手版本：协议必须相等；OCCT 版本必须存在且可解析；给了期望值时
 * 按 {@link occtVersionMatches} 判定（`7.9` 接受 7.9.x）。
 *
 * 为什么客户端还要再查一遍 `parseHandshakeResult` 已经查过的东西：握手的
 * 解析器只保证"能解析且协议相等"，而"OCCT 版本是否是我们期望的构建"是
 * **部署方选项**，不是协议不变量。两者分开，错误信息也就能分开。
 */
export function checkNativeSidecarVersions(
  input: NativeSidecarVersionCheckInput,
): NativeSidecarVersionCheck {
  const clientProtocolVersion =
    input.clientProtocolVersion ?? NATIVE_SIDECAR_PROTOCOL_VERSION
  const problems: NativeVersionProblem[] = []
  const protocol = input.handshakeProtocolVersion
  if (typeof protocol !== 'number' || !Number.isInteger(protocol)) {
    problems.push({
      code: 'protocol-missing',
      message: `sidecar 握手没有报告合法的 protocolVersion（收到 ${JSON.stringify(protocol)}）。`,
    })
  } else if (protocol !== clientProtocolVersion) {
    problems.push({
      code: 'protocol-mismatch',
      message:
        `sidecar 协议版本 ${protocol} 与客户端 ${clientProtocolVersion} 不一致；` +
        '请把 sidecar 与客户端升级到同一版本（协议不等时不按旧字段猜）。',
    })
  }

  const actualRaw = input.actualOcctVersion
  const actualText = typeof actualRaw === 'string' ? actualRaw.trim() : ''
  if (actualText === '') {
    problems.push({
      code: 'occt-version-missing',
      message: `sidecar 握手没有报告 occtVersion（收到 ${JSON.stringify(actualRaw)}）。`,
    })
    return { ok: problems.length === 0, problems }
  }
  const actual = parseOcctVersion(actualText)
  if (actual === null) {
    problems.push({
      code: 'occt-version-invalid',
      message: `sidecar 报告的 occtVersion=${JSON.stringify(actualText)} 不是合法版本号。`,
    })
    return { ok: problems.length === 0, problems }
  }
  if (input.expectedOcctVersion !== undefined) {
    const expected = parseOcctVersion(input.expectedOcctVersion)
    if (expected === null) {
      problems.push({
        code: 'occt-version-invalid',
        message:
          `期望的 OCCT 版本 ${JSON.stringify(input.expectedOcctVersion)} 不是合法版本号；` +
          '应形如 7.9 或 7.9.1。',
      })
    } else if (!occtVersionMatches(expected, actual)) {
      problems.push({
        code: 'occt-version-mismatch',
        message:
          `sidecar 基于 OCCT ${formatOcctVersion(actual)}，与期望的 ` +
          `${formatOcctVersion(expected)} 不一致（7.9 接受 7.9.x，7.9.1 要求补丁位相等）；` +
          '请重新构建 sidecar 或调整期望值。',
      })
    }
  }
  return { ok: problems.length === 0, problems }
}
