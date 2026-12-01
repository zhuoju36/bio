/**
 * 3dm 交换格式的公开契约。
 *
 * 错误是**值的一部分**：一次导入失败（坏字节、非 3dm、无法换算）不应该让
 * 调用方去猜异常类型，因此用带 `code` 的 `Bio3dmError`；而“文件能读、但某些
 * 对象类型不支持”属于部分成功，写在 `warnings` 里，不阻断整份文档。
 */

import type { ArchDocument } from '@building-in-one/bio-geo'

/** 导入结果：合法 ArchDocument v2 + 逐条可读的告警。 */
export interface Import3dmResult {
  document: ArchDocument
  warnings: string[]
}

/** 导出结果：3dm 字节 + 逐条可读的告警（不支持的对象类型等）。 */
export interface Export3dmResult {
  bytes: Uint8Array
  warnings: string[]
}

/** 3dm 交换层错误码。调用方按 code 分支，不要匹配 message。 */
export const BIO_3DM_ERROR_CODES = ['bio-3dm-invalid'] as const

export type Bio3dmErrorCode = (typeof BIO_3DM_ERROR_CODES)[number]

/**
 * 3dm 交换层错误。
 *
 * `bio-3dm-invalid` 覆盖“字节不是 3dm / 文件结构损坏 / 导出的文档本身不合法”
 * 三类硬失败；都属于“没拿到可用结果”，与 warnings 的部分成功区分开。
 */
export class Bio3dmError extends Error {
  readonly code: Bio3dmErrorCode

  constructor(code: Bio3dmErrorCode, message: string) {
    super(message)
    this.name = 'Bio3dmError'
    this.code = code
  }
}
