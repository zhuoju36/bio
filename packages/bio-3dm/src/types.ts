/**
 * 3dm 交换格式的公开契约。
 *
 * 错误是**值的一部分**：一次导入失败（坏字节、非 3dm、无法换算）不应该让
 * 调用方去猜异常类型，因此用带 `code` 的 `Bio3dmError`；而“文件能读、但某些
 * 对象类型不支持”属于部分成功，写在 `warnings` 里，不阻断整份文档。
 */

import type { ArchDocument } from '@building-in-one/bio-geo'

/**
 * 3dm 导入的原始字节上限（64 MiB，P322）。
 *
 * `rhino3dm` 的解析在**同步**函数里完成，恶意/损坏文件可以让内部对象表按
 * 文件大小成倍放大；上游 HTTP 层通常有 body 限制，但 `import3dm` 是公开 API，
 * 必须在解析前自己判一次。64 MiB 与 `SOLID_MAX_IMPORT_BYTES`、演示服务的
 * 3dm 上传口径一致；超过报 `bio-3dm-invalid`（不是"文件坏了"，是"文件太大，
 * 本导入器不处理"）。
 */
export const BIO_3DM_MAX_IMPORT_BYTES = 64 * 1024 * 1024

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
export const BIO_3DM_ERROR_CODES = [
  'bio-3dm-invalid',
  /**
   * 文档含中性 `brep` 对象，但调用方没有提供 3dm Brep 写入字节。
   *
   * 3dm Brep 的序列化必须由原生 sidecar（`--write-brep-json`）完成；wasm
   * 路径没有从控制网构造 ON_Brep 的入口。缺 writer 时**显式失败**，不能把
   * brep 静默丢成一条 warning——那会让“导出成功”变成假成功。
   */
  'bio-3dm-brep-writer-missing',
] as const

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
