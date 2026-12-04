/**
 * NDJSON（每行一个 JSON）流式解析器。
 *
 * 为什么必须流式：sidecar 的**单行**可以很大（一个 Mesh 的顶点/索引数组），
 * 但“整份输出”在 1.73 GiB 文件下只有几千行。用 `readline`/一次性
 * `readFile` 都会把整份输出读进内存；这里按 chunk 切行，内存上界是“当前这一
 * 行 + 一个 chunk”，同时用 `TextDecoder({stream:true})` 处理 UTF-8 多字节
 * 字符跨 chunk 的情况（图层名/对象名可以是中文）。
 *
 * 协议错误（坏 JSON）在**当下这一行**就抛出，带上行号与截断后的原文；上层
 * 捕获后会强杀 sidecar，不会继续读一个已经不可信的流。
 */

import { Bio3dmNativeError } from './types.ts'

/** 一行记录：`line` 是 1-based 行号（空行也计数），`value` 是 JSON.parse 结果。 */
export interface NdjsonRecord {
  readonly line: number
  readonly value: unknown
}

/** 错误信息里最多带多长原文，避免把一条几十 MB 的坏行原样塞进 message。 */
const SNIPPET_MAX_LENGTH = 200

function snippet(text: string): string {
  const trimmed = text.trim()
  return trimmed.length <= SNIPPET_MAX_LENGTH
    ? trimmed
    : `${trimmed.slice(0, SNIPPET_MAX_LENGTH)}…（共 ${trimmed.length} 字符）`
}

/**
 * 把字节/字符串块流解析成 `{line, value}`。
 *
 * - 空行（含只有 `\r` 的行）跳过，但行号继续递增；
 * - 最后一行没有换行符也接受（协议允许“末行无换行”）；
 * - 坏 JSON 抛 `bio-3dm-native-protocol`，message 带行号。
 */
export async function* readNdjsonRecords(
  source: AsyncIterable<string | Uint8Array>,
): AsyncGenerator<NdjsonRecord> {
  const decoder = new TextDecoder('utf-8')
  // 当前行尚未遇到 `\n` 的片段。用数组而不用 `buffer +=`：超长行被拆成很多
  // chunk 时，反复拼接长字符串会退化成 O(n²)。
  let parts: string[] = []
  let line = 1

  const parse = (text: string, lineNumber: number): NdjsonRecord | undefined => {
    if (text.trim() === '') return undefined
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Bio3dmNativeError(
        'bio-3dm-native-protocol',
        `sidecar 第 ${lineNumber} 行不是合法 JSON：${message}；原文：${snippet(text)}`,
        { line: lineNumber },
      )
    }
    return { line: lineNumber, value }
  }

  for await (const chunk of source) {
    const text = typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
    let start = 0
    for (;;) {
      const newline = text.indexOf('\n', start)
      if (newline < 0) {
        if (start < text.length) parts.push(text.slice(start))
        break
      }
      parts.push(text.slice(start, newline))
      const record = parse(parts.join(''), line)
      parts = []
      line += 1
      if (record !== undefined) yield record
      start = newline + 1
    }
  }

  // 冲掉解码器内部残留的多字节片段，再处理“末行没有换行”的情况。
  const tail = decoder.decode()
  if (tail !== '') parts.push(tail)
  if (parts.length > 0) {
    const record = parse(parts.join(''), line)
    if (record !== undefined) yield record
  }
}
