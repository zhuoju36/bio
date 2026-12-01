/**
 * glTF/GLB 交换格式的公开契约。
 *
 * 与 `bio-3dm` 同口径：硬失败（坏字节、非 glTF、文档本身不合法）用带 `code`
 * 的 `BioGltfError`；“文件能读，但个别几何/模式不支持”属于部分成功，逐条写
 * `warnings` 并跳过，不阻断整份文档。
 */

import type { ArchDocument } from '@building-in-one/bio-geo'

/** 导入结果：合法 ArchDocument v2 + 逐条可读的告警。 */
export interface ImportGltfResult {
  document: ArchDocument
  warnings: string[]
}

/**
 * 导出结果：glTF 字节 + MIME。
 *
 * 当前导出固定输出 GLB（`model/gltf-binary`）；契约里保留 `model/gltf+json`
 * 是为了让将来“导出 .gltf + 内嵌 base64 buffer”时调用方不必改类型分支。
 */
export interface ExportGltfResult {
  bytes: Uint8Array
  mimeType: 'model/gltf-binary' | 'model/gltf+json'
  warnings: string[]
}

/** glTF 交换层错误码。调用方按 code 分支，不要匹配 message。 */
export const BIO_GLTF_ERROR_CODES = ['bio-gltf-invalid'] as const

export type BioGltfErrorCode = (typeof BIO_GLTF_ERROR_CODES)[number]

/**
 * glTF 交换层错误。
 *
 * `bio-gltf-invalid` 覆盖“字节不是 glTF 2.0 / GLB 结构损坏 / 外部 .bin 无法
 * 读取 / 导出的文档不合法 / JSON 不是对象”等硬失败；与 `warnings` 的部分
 * 成功区分开。
 */
export class BioGltfError extends Error {
  readonly code: BioGltfErrorCode

  constructor(code: BioGltfErrorCode, message: string) {
    super(message)
    this.name = 'BioGltfError'
    this.code = code
  }
}
