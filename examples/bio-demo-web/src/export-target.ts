/**
 * 导出端点（M1）的**目标适配**：把"正常导出响应"与"可选 `sink`"合到一起。
 *
 * 六个导出端点（结构 CSV / 结构 DXF / 结构 S2K / 3D DXF / 3D 3DM）各自的
 * 响应体形状不同，但"是否写本机路径"的判定完全一样：
 *
 *  1. 没有 `sink` 或 `sink.kind === 'download'` → 原响应一个字不改（客户端
 *     下载，旧行为）；
 *  2. `sink.kind === 'path'` 且导出成功 → 从响应体取字节，交给
 *     `writeFileSink` 写盘，回 `{ok:true,savedPath,bytes,filename,...}`；
 *  3. 导出失败（非 200 / `ok:false`）→ **不写盘**，原错误帧原样返回；
 *  4. 写盘失败 → 用 `writeFileSink` 的稳定错误码回帧（403 / 404 / 413 / 500）。
 *
 * 这个模块只做"帧 → 帧"的纯逻辑，HTTP 写在 `server.ts`；单测用六种端点各自的
 * 代表性响应体直接跑，不需要启动服务。
 *
 * 字节来源：`bytesBase64`（DXF / 3DM 的既有形状）或 `text`（S2K 的既有形状，
 * 按 UTF-8 编码；CSV 由调用方显式传 `bytes`，因为它的响应体是文本而不是
 * JSON 对象）。**取的就是下载时客户端会拿到的同一份字节**——路径写盘与下载
 * 的内容一致性由这里保证。
 */

import type { FileCapabilities, FileSink, FileSourceError } from './file-source.ts'
import { writeFileSink } from './file-source.ts'

/** 导出端点的 HTTP 帧（与 `GeoApiResponse` / `ApiResponse` 同形）。 */
export interface ExportFrame {
  readonly status: number
  readonly body: unknown
}

/** 从导出响应体里取出的产物。 */
export interface ExportArtifact {
  readonly filename: string
  readonly bytes: Uint8Array
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function filenameOf(body: unknown, fallback: string): string {
  if (!isRecord(body)) return fallback
  const value = body['filename']
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/**
 * 从既有导出响应体里取字节：`bytesBase64` 优先，其次 `text`（UTF-8）。
 *
 * 两样都没有 / base64 为空 → `undefined`（调用方按 500 `file-write-failed`
 * 处理：这是服务端自己的响应缺字段，不是用户输入问题）。
 */
export function exportArtifactOf(body: unknown): ExportArtifact | undefined {
  if (!isRecord(body)) return undefined
  const bytesBase64 = body['bytesBase64']
  if (typeof bytesBase64 === 'string' && bytesBase64 !== '') {
    return {
      filename: filenameOf(body, 'export.bin'),
      bytes: new Uint8Array(Buffer.from(bytesBase64, 'base64')),
    }
  }
  const text = body['text']
  if (typeof text === 'string') {
    return {
      filename: filenameOf(body, 'export.txt'),
      bytes: new TextEncoder().encode(text),
    }
  }
  return undefined
}

function writeFailureFrame(error: FileSourceError): ExportFrame {
  return {
    status: error.status,
    body: {
      ok: false,
      error: { code: error.code, message: error.message, field: 'sink' },
    },
  }
}

/**
 * 把一次导出响应与可选 `sink` 合成最终帧。
 *
 * @param options.sink 已解析的 `FileSink`（`undefined` = 下载，原样返回）
 * @param options.status 端点原本会返回的状态码
 * @param options.body 端点原本会返回的响应体
 * @param options.bytes 显式字节（CSV 文本响应必须给；不给则从 `body` 里取）
 * @param options.filename 显式文件名（CSV 的 `Content-Disposition` 用；不给则取 body）
 * @param options.capabilities 服务端能力（路径准入）
 * @param options.maxBytes 本次端点允许的最大字节（缺省能力上限）
 */
export async function respondExportWithSink(options: {
  readonly sink: FileSink | undefined
  readonly status: number
  readonly body: unknown
  readonly bytes?: Uint8Array
  readonly filename?: string
  readonly capabilities: FileCapabilities
  readonly maxBytes?: number
}): Promise<ExportFrame> {
  const { sink, status, body, capabilities } = options
  // 下载（或缺省）：**原响应**原样返回，一个字节都不改。
  if (sink === undefined || sink.kind !== 'path') return { status, body }
  // 导出失败：不写盘，错误帧原样返回（不把 409/422 变成 500）。
  if (status !== 200) return { status, body }
  if (isRecord(body) && body['ok'] === false) return { status, body }

  let bytes = options.bytes
  if (bytes === undefined) {
    const artifact = exportArtifactOf(body)
    if (artifact === undefined) {
      return writeFailureFrame({
        code: 'file-write-failed',
        status: 500,
        message:
          '导出响应缺少文件字节（bytesBase64 / text），无法写入本机路径；' +
          '这是服务端响应形状缺陷，请报告。',
      })
    }
    bytes = artifact.bytes
  }
  const filename = options.filename ?? filenameOf(body, 'export.bin')

  const written = await writeFileSink(sink, bytes, {
    capabilities,
    ...(options.maxBytes === undefined ? {} : { maxBytes: options.maxBytes }),
  })
  if (written.ok !== true) return writeFailureFrame(written.error)

  // 保留端点自己的统计 / warnings / skipped（对话框的成功摘要要用），
  // 只补目标字段；`bytes` 是**实际写入字节数**（S2K 原本就有同义字段）。
  const base = isRecord(body) ? body : {}
  return {
    status: 200,
    body: {
      ...base,
      ok: true,
      filename,
      savedPath: written.savedPath,
      bytes: written.bytes,
      ...(written.overwrote === true ? { overwrote: true } : {}),
      ...(written.warning === undefined ? {} : { warning: written.warning }),
    },
  }
}
