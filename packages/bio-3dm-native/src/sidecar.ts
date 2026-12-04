/**
 * Python sidecar 的进程管理：定位解释器、探测 rhino3dm、spawn、超时与退出码。
 *
 * 这一层只负责“把进程安全地跑完”，不理解 3dm 语义；对象/图层的映射在
 * `import.ts`。分开的原因是：超时/退出码/坏 JSON 是传输问题，验收脚本与
 * 单测可以在不碰真实 3dm 的情况下分别覆盖。
 *
 * 为什么把 sidecar 放在仓库的 `tools/` 而不是打进 npm 包：Python 脚本不属于
 * TS 构建产物，且它必须和 venv 一起部署；`sidecarPath` 选项允许部署方把脚本
 * 放到任意位置。`files` 只发布 dist，npm 用户需显式提供脚本路径。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readNdjsonRecords } from './ndjson.ts'
import {
  Bio3dmNativeError,
  DEFAULT_SIDECAR_TIMEOUT_MS,
} from './types.ts'
import type { Native3dmAvailability } from './types.ts'

/** 探测 `import rhino3dm` 的超时：venv 正常时 <1 s，15 s 足够冷启动。 */
const PROBE_TIMEOUT_MS = 15_000

/** 退出码错误里最多带多少 stderr 字符（防止把整段 traceback 塞进 HTTP 响应）。 */
const STDERR_TAIL_CHARS = 16 * 1024

/** 默认的 sidecar 脚本位置（相对本文件；src 与 dist 到仓库根的深度相同）。 */
export function defaultSidecarPath(): string {
  const fromEnv = process.env['BIO_3DM_NATIVE_SIDECAR']?.trim()
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv
  return fileURLToPath(new URL('../../../tools/rhino3dm-sidecar/import_3dm.py', import.meta.url))
}

/**
 * 解释器候选顺序。
 *
 * 显式参数 > `BIO_3DM_NATIVE_PYTHON` > 开发用 `/tmp/bio-3dm-native-venv`
 * （与 `tools/rhino3dm-sidecar/README.md` 的创建命令一致，让真机验收不用额外
 * 设环境变量）> PATH 上的 `python3` / `python`。
 *
 * 生产部署应显式设置 `BIO_3DM_NATIVE_PYTHON`：`/tmp` 不是持久位置，也不该
 * 成为部署契约的一部分。
 */
export function pythonCandidates(explicit?: string): string[] {
  const candidates: string[] = []
  const add = (value: string | undefined): void => {
    if (value === undefined) return
    const trimmed = value.trim()
    if (trimmed !== '' && !candidates.includes(trimmed)) candidates.push(trimmed)
  }
  add(explicit)
  add(process.env['BIO_3DM_NATIVE_PYTHON'])
  // 兼容早期脚本可能用过的名字；只做兜底，文档只提 BIO_3DM_NATIVE_PYTHON。
  add(process.env['BIO_3DM_PYTHON'])
  const devVenv = join(tmpdir(), 'bio-3dm-native-venv', 'bin', 'python')
  if (existsSync(devVenv)) add(devVenv)
  add('python3')
  add('python')
  return candidates
}

/** 探测某个解释器能否 `import rhino3dm`；成功返回版本号，失败返回 undefined。 */
async function probePython(pythonPath: string): Promise<string | undefined> {
  return await new Promise<string | undefined>((resolve) => {
    let settled = false
    const finish = (value: string | undefined): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(pythonPath, ['-c', 'import rhino3dm; print(rhino3dm.__version__)'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      })
    } catch {
      resolve(undefined)
      return
    }
    let stdout = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      // 版本号很短；仍然设上限，避免异常解释器刷屏。
      if (stdout.length < 4096) stdout += chunk.toString('utf8')
    })
    // stderr 只用于判失败，不需要内容。
    child.stderr?.on('data', () => {})
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(undefined)
    }, PROBE_TIMEOUT_MS)
    child.once('error', () => finish(undefined))
    child.once('close', (code) => {
      finish(code === 0 && stdout.trim() !== '' ? stdout.trim() : undefined)
    })
  })
}

/**
 * 探测原生 sidecar 是否可用。
 *
 * 不做模块级缓存：调用方（服务端）自己缓存结果并在部署修复后失效；测试也
 * 需要能针对不同的解释器路径重复探测。
 */
export async function probeNative3dm(options?: {
  readonly pythonPath?: string
  readonly sidecarPath?: string
}): Promise<Native3dmAvailability> {
  const sidecarPath = options?.sidecarPath ?? defaultSidecarPath()
  if (!existsSync(sidecarPath)) {
    return {
      available: false,
      sidecarPath,
      reason: `sidecar 脚本不存在：${sidecarPath}。请确认仓库完整，或设置 BIO_3DM_NATIVE_SIDECAR。`,
    }
  }
  const tried: string[] = []
  for (const candidate of pythonCandidates(options?.pythonPath)) {
    tried.push(candidate)
    const version = await probePython(candidate)
    if (version !== undefined) {
      return { available: true, pythonPath: candidate, sidecarPath, rhino3dmVersion: version }
    }
  }
  return {
    available: false,
    sidecarPath,
    reason:
      `没有可用的 Python + rhino3dm（已尝试：${tried.join(', ')}）。` +
      '安装方式：python3 -m venv /tmp/bio-3dm-native-venv && ' +
      '/tmp/bio-3dm-native-venv/bin/pip install rhino3dm；' +
      '然后用 BIO_3DM_NATIVE_PYTHON 指向该解释器。',
  }
}

/** `runSidecar` 的入参。 */
export interface RunSidecarOptions {
  readonly filePath: string
  readonly pythonPath: string
  readonly sidecarPath: string
  readonly timeoutMs?: number
  readonly env?: Readonly<Record<string, string>>
  /** 每解析出一行就回调；回调抛错会强杀子进程并原样向上抛。 */
  readonly onRecord: (record: unknown) => void
}

/** `runSidecar` 的返回值：正常退出时的耗时与 stderr 尾部。 */
export interface SidecarOutcome {
  readonly elapsedMs: number
  readonly stderrTail: string
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 运行 sidecar 直到退出，逐行把记录交给 `onRecord`。
 *
 * 失败语义：
 *  - spawn 失败（ENOENT/EACCES）→ `bio-3dm-native-spawn-failed`；
 *  - 超时 → 强杀后 `bio-3dm-native-timeout`；
 *  - 非零退出 → `bio-3dm-native-exit`，message 带退出码与 stderr 尾部；
 *  - 回调里的错误（坏 JSON、sidecar error 行）原样抛出。
 */
export async function runSidecar(options: RunSidecarOptions): Promise<SidecarOutcome> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS
  const started = Date.now()

  let child: ReturnType<typeof spawn>
  try {
    child = spawn(options.pythonPath, [options.sidecarPath, options.filePath], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, ...options.env },
    })
  } catch (error) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `无法启动 Python sidecar（${options.pythonPath}）：${messageOf(error)}`,
    )
  }

  if (child.stdout === null) {
    child.kill('SIGKILL')
    throw new Bio3dmNativeError('bio-3dm-native-spawn-failed', 'sidecar 没有可读的 stdout 管道')
  }

  let stderrTail = ''
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail += chunk.toString('utf8')
    // 只保留尾部：traceback 的关键行在最后，也避免无限增长。
    if (stderrTail.length > STDERR_TAIL_CHARS) {
      stderrTail = stderrTail.slice(-STDERR_TAIL_CHARS)
    }
  })

  // 'error' 与 'close' 二选一；用 settled 防止 spawn 失败时两者都触发。
  let exitResolved = false
  const exited = new Promise<{ code: number | null; signal: string | null }>(
    (resolve, reject) => {
      child.once('error', (error) => {
        if (exitResolved) return
        exitResolved = true
        reject(error)
      })
      child.once('close', (code, signal) => {
        if (exitResolved) return
        exitResolved = true
        resolve({ code, signal })
      })
    },
  )
  // 回调提前抛错时我们不会再 await 这个 Promise；挂一个空 catch 防止
  // unhandledRejection 把进程带崩（真正的错误已经由调用栈抛出）。
  exited.catch(() => {})

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, timeoutMs)

  try {
    for await (const record of readNdjsonRecords(child.stdout)) {
      options.onRecord(record.value)
    }
    const exit = await exited
    const elapsedMs = Date.now() - started
    if (timedOut) {
      throw new Bio3dmNativeError(
        'bio-3dm-native-timeout',
        `sidecar 超过 ${timeoutMs} ms 未完成，已强制结束（文件：${options.filePath}）`,
        { timeoutMs, elapsedMs, stderr: stderrTail },
      )
    }
    if (exit.code !== 0) {
      throw new Bio3dmNativeError(
        'bio-3dm-native-exit',
        `sidecar 退出码 ${String(exit.code)}${
          exit.signal === null ? '' : `（信号 ${exit.signal}）`
        }：${stderrTail.trim() === '' ? '没有 stderr 输出' : stderrTail.trim()}`,
        { exitCode: exit.code, signal: exit.signal, stderr: stderrTail },
      )
    }
    return { elapsedMs, stderrTail }
  } catch (error) {
    if (error instanceof Bio3dmNativeError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new Bio3dmNativeError(
        'bio-3dm-native-unavailable',
        `找不到 Python 解释器：${options.pythonPath}。请设置 BIO_3DM_NATIVE_PYTHON。`,
      )
    }
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `Python sidecar 运行失败：${messageOf(error)}`,
      { stderr: stderrTail },
    )
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
}
