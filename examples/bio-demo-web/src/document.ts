import { FORMAT_VERSION, migrateDocumentToCurrent } from '@building-in-one/bio-struct-analysis'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

/**
 * 文档加载：**版本门 + 迁移入口**（ADR-0099 / ADR-0100 / ADR-0021）。
 *
 * 服务端拿到一份文档（读文件或内存夹具）时，必须先回答"这是哪个版本"再打开：
 *  - `formatVersion === 10`：原样交给工作台（严格校验由 `open` 负责）；
 *  - `formatVersion === 9`：经 `migrateDocumentToCurrent` 单向无损迁移到 v10
 *    （I part 补下翼缘、Link stiffness 包装成 linkProperties），再交给工作台；
 *  - 其它版本：显式报 `format-version-unsupported`。v8 及更早文件**已不再支持
 *    读取**（ADR-0021 明确不写跨多版本迁移）。把旧文档静默当成当前版本会伪装出
 *    确定的语义，比打不开危险得多。
 *
 * 为什么不在这里做完整校验：`ctx.structAnalysis.open` 已经是**唯一**严格入口
 * （结构、单位、`error` 级问题的消息都由它给）。加载器若再校验一遍，
 * 两套消息迟早漂移；这里只负责"认版本"这一件事。
 */

/** 普通对象守卫（文档来自磁盘/请求体，运行时不可信）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 安全地写出未知值：`String` / 模板插值对畸形对象可能抛。 */
function describeValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // BigInt / 循环引用 / 被破坏的 toJSON：退回类型名。
  }
  return `<${typeof value}>`
}

/**
 * 按 `formatVersion` 选择"直接打开 / 显式拒绝"。
 *
 * 只接受 **v10** 与可迁移的 **v9**；v8 及更早与其它版本一律显式拒绝，消息说明支持
 * 范围与下一步怎么做。返回的文档已确认是当前格式（v10），字段级自洽性仍由 `open`
 * 严格校验。
 *
 * @throws 文档不是对象、或版本不是 v10 / v9 时抛出。
 */
export function normalizeOpenDocument(raw: unknown): ProjectDocumentV8 {
  if (!isRecord(raw)) {
    throw new Error(
      `document-malformed: 文档必须是对象（实际 ${describeValue(raw)}）；` +
        '无法读取，请检查文件内容。',
    )
  }

  const version = raw['formatVersion']
  if (version === FORMAT_VERSION || version === 9) {
    // 统一走迁移入口：v10 原样返回，v9 迁移为 v10。字段级自洽性由调用方的
    // `StructModelStore.from` / 工作台 `open` 严格校验。
    return migrateDocumentToCurrent(raw)
  }

  throw new Error(
    `format-version-unsupported: 文档格式版本为 ${describeValue(version)}；` +
      `本程序只支持 v${FORMAT_VERSION}（v9 文档自动经 migrateDocumentToCurrent 迁移到 v${FORMAT_VERSION}；` +
      'v8 及更早版本不做迁移，ADR-0021）。请按当前版本重建文档：材料写进 `materials[]`（elastic.E kPa / ' +
      'elastic.density kN/m³），截面写进 `frameSections / surfaceSections / solidSections` ' +
      '的 parts，构件只给 `sectionId`（字符串）。',
  )
}
