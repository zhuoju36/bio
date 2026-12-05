/**
 * 文档 → 3dm 导出（含中性 B-Rep）。
 *
 * 分工：
 *  - **Brep**：`brep` 对象的曲面/曲线/trim 表交给原生 sidecar
 *    `--write-brep-json` 构造 `ON_Brep`，写成一份只含 Brep 的 3dm；wasm 路径
 *    没有从控制网构造 ON_Brep 的入口（见 `bio-3dm` 的 `Export3dmOptions`）。
 *  - **其余几何**（点/曲线/网格/块）：仍由 `bio-3dm` 的 wasm 导出写入。
 *  - 最后由 `bio-3dm` 把 Brep 3dm 里的对象按文档顺序合并进最终文件；两边数量
 *    不一致显式报错（不静默漏对象）。
 *
 * 没有 sidecar / 没有 writer 时，含 Brep 的文档导出**显式失败**，不静默丢。
 */

import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { serializeBrepLine } from '@building-in-one/bio-geom'
import type { BioGeomBrep } from '@building-in-one/bio-geom'
import { export3dm } from '@building-in-one/bio-3dm'
import type { Export3dmResult } from '@building-in-one/bio-3dm'
import type { ArchDocument, GeoBrepDef } from '@building-in-one/bio-geo'

import { resolveNative3dmBinary } from './sidecar.ts'
import { Bio3dmNativeError, DEFAULT_SIDECAR_TIMEOUT_MS } from './types.ts'

/** 单个 Brep 的中性几何 + 文档身份（合并时按数组顺序对应对象）。 */
export interface BrepExportInput {
  readonly objectId: string
  readonly brep: BioGeomBrep
  readonly name?: string
}

/** 写 Brep 3dm 的选项。 */
export interface WriteBreps3dmOptions {
  /** 原生 `3dm-sidecar` 路径；缺省按 `BIO_3DM_NATIVE_BIN`/构建产物/PATH 自动发现。 */
  readonly binPath?: string
  /** 子进程超时（毫秒）；缺省 300 s。 */
  readonly timeoutMs?: number
  /** 追加/覆盖环境变量。 */
  readonly env?: Readonly<Record<string, string>>
}

/** 写 Brep 3dm 的结果。 */
export interface WriteBreps3dmResult {
  /** 只含 Brep 对象的 3dm 字节（交给 `export3dm({brepBytes})` 合并）。 */
  readonly bytes: Uint8Array
  /** sidecar 的逐条 warning（面级跳过、trim 容差等）。 */
  readonly warnings: string[]
  /** Brep 数（与输入条数一致）。 */
  readonly brepCount: number
  /** sidecar 报告的写出耗时（毫秒）。 */
  readonly elapsedMs: number
  /** 写出的 Brep-only 3dm 文件字节数（输出体积报告）。 */
  readonly fileBytes: number
}

/** 原生导出结果（3dm 字节 + 统计）。 */
export interface Export3dmWithBrepsResult extends Export3dmResult {
  readonly stats: {
    /** 文档里的中性 Brep 数。 */
    readonly brepCount: number
    /** Brep-only 3dm 的字节数（无 Brep 时为 0）。 */
    readonly brepFileBytes: number
    /** sidecar 写 Brep 的耗时（无 Brep 时为 0）。 */
    readonly brepWriterMs: number
    /** 从调用到返回的总耗时。 */
    readonly totalMs: number
    /** 最终 3dm 的字节数。 */
    readonly fileBytes: number
  }
}

/** 收集文档里的 brep 对象（保持文档顺序，与 writeBrepObjects 的合并顺序一致）。 */
export function collectBrepExports(document: ArchDocument): BrepExportInput[] {
  const inputs: BrepExportInput[] = []
  for (const object of document.objects) {
    if (object.kind !== 'brep') continue
    const typed = object as GeoBrepDef
    const name =
      typed.style?.name !== undefined && typed.style.name !== ''
        ? typed.style.name
        : typed.id
    inputs.push({ objectId: typed.id, brep: typed.brep, name })
  }
  return inputs
}

/**
 * 用原生 sidecar 把一组中性 Brep 写成只含 Brep 的 3dm 字节。
 *
 * 输入格式是 NDJSON：每行一个 `bio-geom` 文档（`{"format":"bio-geom",...}`），
 * writer 自动识别并跳过 header/done/非 Brep 行。顺序即输出对象顺序。
 */
export async function writeBrepsTo3dm(
  breps: readonly BrepExportInput[],
  options: WriteBreps3dmOptions = {},
): Promise<WriteBreps3dmResult> {
  const started = Date.now()
  if (breps.length === 0) {
    return { bytes: new Uint8Array(0), warnings: [], brepCount: 0, elapsedMs: 0, fileBytes: 0 }
  }
  const binPath = resolveBrepWriterBinary(options.binPath)
  const timeoutMs = options.timeoutMs ?? DEFAULT_SIDECAR_TIMEOUT_MS
  const directory = await mkdtemp(join(tmpdir(), 'bio-brep-export-'))
  const inputPath = join(directory, 'breps.ndjson')
  const outputPath = join(directory, 'breps.3dm')
  try {
    const lines = breps.map((item) => {
      const line = serializeBrepLine(item.brep)
      if (item.name === undefined || item.name === '') return line
      // writer 从行顶层读 name（bio-geom 文档的未知字段被忽略），用于 3dm 对象名。
      const value = JSON.parse(line) as Record<string, unknown>
      value['name'] = item.name
      return JSON.stringify(value)
    })
    await writeFile(inputPath, `${lines.join('\n')}\n`, 'utf8')
    const summary = await runWriteSidecar({
      binPath,
      inputPath,
      outputPath,
      timeoutMs,
      ...(options.env !== undefined ? { env: options.env } : {}),
    })
    const bytes = new Uint8Array(await readFile(outputPath))
    return {
      bytes,
      warnings: summary.warnings,
      brepCount: breps.length,
      elapsedMs: summary.elapsedMs || Date.now() - started,
      fileBytes: bytes.byteLength,
    }
  } finally {
    // 临时目录无论成功失败都删：大模型 Brep 3dm 可能上百 MB，不能留垃圾。
    await rm(directory, { recursive: true, force: true })
  }
}

/**
 * 文档 → 3dm 字节（Brep 走原生 writer，其余走 wasm）。
 *
 * 失败是**显式**的：无 Brep 时与旧 `export3dm(document)` 等价；有 Brep 而
 * sidecar 不可用时抛 `bio-3dm-native-unavailable`，不会退化成“导出成功但少了
 * 全部 Brep”。
 */
export async function export3dmWithBreps(
  document: ArchDocument,
  options: WriteBreps3dmOptions = {},
): Promise<Export3dmWithBrepsResult> {
  const started = Date.now()
  const breps = collectBrepExports(document)
  if (breps.length === 0) {
    const result = export3dm(document)
    return {
      ...result,
      stats: {
        brepCount: 0,
        brepFileBytes: 0,
        brepWriterMs: 0,
        totalMs: Date.now() - started,
        fileBytes: result.bytes.byteLength,
      },
    }
  }
  const written = await writeBrepsTo3dm(breps, options)
  const result = export3dm(document, { brepBytes: written.bytes })
  return {
    bytes: result.bytes,
    warnings: [...written.warnings, ...result.warnings],
    stats: {
      brepCount: breps.length,
      brepFileBytes: written.fileBytes,
      brepWriterMs: written.elapsedMs,
      totalMs: Date.now() - started,
      fileBytes: result.bytes.byteLength,
    },
  }
}

/** 解析 writer 可执行文件：显式路径优先，否则自动发现（与读路径同一套候选）。 */
function resolveBrepWriterBinary(explicit: string | undefined): string {
  if (explicit !== undefined && explicit.trim() !== '') {
    return explicit
  }
  const resolution = resolveNative3dmBinary()
  if (resolution.ok && resolution.binPath !== undefined) return resolution.binPath
  throw new Bio3dmNativeError(
    'bio-3dm-native-unavailable',
    '文档含中性 B-Rep，但找不到可用的原生 3dm sidecar（--write-brep-json）：' +
      `${resolution.reason ?? '未设置 BIO_3DM_NATIVE_BIN'}。` +
      '构建方式见 tools/3dm-sidecar/README.md；或用 BIO_3DM_NATIVE_BIN 指向已构建的二进制。',
  )
}

interface WriteSidecarSummary {
  readonly warnings: string[]
  readonly elapsedMs: number
}

/** 运行 `3dm-sidecar --write-brep-json <input> --out <output> --units m`。 */
async function runWriteSidecar(options: {
  readonly binPath: string
  readonly inputPath: string
  readonly outputPath: string
  readonly timeoutMs: number
  readonly env?: Readonly<Record<string, string>>
}): Promise<WriteSidecarSummary> {
  const started = Date.now()
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(
      options.binPath,
      ['--write-brep-json', options.inputPath, '--out', options.outputPath, '--units', 'm'],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        env: { ...process.env, ...options.env },
        shell: false,
      },
    )
  } catch (error) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `无法启动 Brep 3dm 写入器（${options.binPath}）：${messageOf(error)}`,
    )
  }
  let stdout = ''
  let stderrTail = ''
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail += chunk.toString('utf8')
    if (stderrTail.length > 4000) stderrTail = stderrTail.slice(-4000)
  })

  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    child.kill('SIGKILL')
  }, options.timeoutMs)
  let exit: { code: number | null; signal: string | null }
  try {
    exit = await new Promise<{ code: number | null; signal: string | null }>(
      (resolveExit, reject) => {
        child.once('error', reject)
        child.once('close', (code, signal) => resolveExit({ code, signal }))
      },
    ).finally(() => clearTimeout(timer))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      throw new Bio3dmNativeError(
        'bio-3dm-native-unavailable',
        `找不到 Brep 3dm 写入器：${options.binPath}。请构建 tools/3dm-sidecar 或设置 BIO_3DM_NATIVE_BIN。`,
      )
    }
    throw new Bio3dmNativeError(
      'bio-3dm-native-spawn-failed',
      `Brep 3dm 写入器启动失败：${messageOf(error)}`,
    )
  }
  if (timedOut) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-timeout',
      `Brep 3dm 写入器超过 ${options.timeoutMs} ms 未完成，已强制结束`,
      { timeoutMs: options.timeoutMs },
    )
  }
  if (exit.code !== 0) {
    throw new Bio3dmNativeError(
      'bio-3dm-native-exit',
      `Brep 3dm 写入器退出码 ${String(exit.code)}${
        exit.signal === null ? '' : `（信号 ${exit.signal}）`
      }：${stderrTail.trim() === '' ? '没有 stderr 输出' : stderrTail.trim()}`,
      { exitCode: exit.code, signal: exit.signal, stderr: stderrTail },
    )
  }
  const summary = parseWriteSummary(stdout)
  return {
    warnings: summary.warnings,
    elapsedMs: summary.elapsedMs > 0 ? summary.elapsedMs : Date.now() - started,
  }
}

/** writer 最后一行是 `{type:"summary", warnings, elapsedMs, ...}`；坏行忽略。 */
function parseWriteSummary(stdout: string): { warnings: string[]; elapsedMs: number } {
  const warnings: string[] = []
  let elapsedMs = 0
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    let value: unknown
    try {
      value = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const record = value as Record<string, unknown>
    if (record['type'] !== 'summary') continue
    if (Array.isArray(record['warnings'])) {
      for (const item of record['warnings']) {
        if (typeof item === 'string') warnings.push(item)
      }
    }
    if (typeof record['elapsedMs'] === 'number' && Number.isFinite(record['elapsedMs'])) {
      elapsedMs = record['elapsedMs']
    }
  }
  return { warnings, elapsedMs }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
